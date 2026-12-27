import { useCallback, useEffect, useRef, useState } from "react";
import {
  Maximize2,
  Minimize2,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export interface ImageLightboxPayload {
  src: string;
  alt?: string;
}

const GLOBAL_IMAGE_LIGHTBOX_EVENT = "docrun:open-image-lightbox";

/**
 * Open the global interactive ImageLightbox from anywhere (including vanilla-DOM
 * ProseMirror NodeViews like VaultImageNode or non-workbench panels).
 */
export function openGlobalImageLightbox(payload: ImageLightboxPayload): void {
  if (typeof window === "undefined" || !payload.src) return;
  window.dispatchEvent(
    new CustomEvent<ImageLightboxPayload>(GLOBAL_IMAGE_LIGHTBOX_EVENT, {
      detail: payload,
    })
  );
}

export function onGlobalImageLightbox(
  handler: (payload: ImageLightboxPayload) => void
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (e: Event) => {
    const detail = (e as CustomEvent<ImageLightboxPayload>).detail;
    if (detail?.src) handler(detail);
  };
  window.addEventListener(GLOBAL_IMAGE_LIGHTBOX_EVENT, listener);
  return () =>
    window.removeEventListener(GLOBAL_IMAGE_LIGHTBOX_EVENT, listener);
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 8;

function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(s * 1000) / 1000));
}

interface ImageLightboxProps {
  src: string | null;
  alt?: string;
  onClose: () => void;
}

/**
 * Interactive desktop & touch Image Lightbox:
 * - Mouse wheel, Ctrl/Cmd + wheel, and trackpad pinch zoom ONLY the image (anchored to cursor)
 *   without triggering DocRun's global interface zoom.
 * - Drag to pan when zoomed in, double-click to toggle 200% zoom / fit, keyboard +/-/0/1/R/Esc,
 *   plus 1:1 original pixel toggle and 90° rotation.
 */
export default function ImageLightbox({
  src,
  alt = "图片预览",
  onClose,
}: ImageLightboxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{
    w: number;
    h: number;
  } | null>(null);
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1280,
    h: typeof window !== "undefined" ? window.innerHeight : 800,
  }));

  useEffect(() => {
    if (!src) return;
    const onResize = () =>
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [src]);

  // Compute exact fit-to-viewport base dimensions so zooming resizes layout width/height directly
  // (avoids WebKitGTK stretching a cached 1x GPU bitmap when using CSS `transform: scale()`).
  const fittedBase = (() => {
    if (!naturalSize) return null;
    const swapped = rotation % 180 !== 0;
    const effW = swapped ? naturalSize.h : naturalSize.w;
    const effH = swapped ? naturalSize.w : naturalSize.h;
    const maxW = Math.max(120, viewport.w * 0.9);
    const maxH = Math.max(120, viewport.h * 0.84);
    const fitRatio = Math.min(1, maxW / effW, maxH / effH);
    return {
      w: Math.max(1, naturalSize.w * fitRatio),
      h: Math.max(1, naturalSize.h * fitRatio),
    };
  })();

  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const offsetRef = useRef(offset);
  offsetRef.current = offset;

  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });

  const pinchRef = useRef<{
    active: boolean;
    startDist: number;
    startScale: number;
  }>({
    active: false,
    startDist: 0,
    startScale: 1,
  });

  // Reset transform whenever a new image is opened
  useEffect(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setNaturalSize(null);
  }, [src]);

  const zoomAtPoint = useCallback(
    (nextScaleRaw: number, clientX?: number, clientY?: number) => {
      const prevScale = scaleRef.current;
      const nextScale = clampScale(nextScaleRaw);
      if (nextScale === prevScale) return;

      if (nextScale <= 1) {
        setScale(nextScale);
        setOffset({ x: 0, y: 0 });
        return;
      }

      const rect = containerRef.current?.getBoundingClientRect();
      if (rect && clientX !== undefined && clientY !== undefined) {
        const cx = clientX - (rect.left + rect.width / 2);
        const cy = clientY - (rect.top + rect.height / 2);
        const ratio = nextScale / prevScale;
        const cur = offsetRef.current;
        setOffset({
          x: cx - (cx - cur.x) * ratio,
          y: cy - (cy - cur.y) * ratio,
        });
      }
      setScale(nextScale);
    },
    []
  );

  const handleResetFit = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const handleToggleActualSize = useCallback(() => {
    if (!naturalSize || !fittedBase) {
      zoomAtPoint(scaleRef.current > 1.05 ? 1 : 2);
      return;
    }
    const actualScale = clampScale(naturalSize.w / fittedBase.w);
    if (Math.abs(scaleRef.current - actualScale) < 0.08) {
      handleResetFit();
    } else {
      setScale(actualScale);
      setOffset({ x: 0, y: 0 });
    }
  }, [fittedBase, handleResetFit, naturalSize, zoomAtPoint]);

  // Attach non-passive wheel listener directly on the lightbox root to zoom ONLY the image
  // and prevent WebView / global uiZoom from ever zooming the page.
  useEffect(() => {
    if (!src) return;
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;

      const rawDelta =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? e.deltaY * 32
          : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? e.deltaY * 400
            : e.deltaY;

      // Smooth exponential factor for trackpad pinch & crisp step for mouse wheel notches
      const factor =
        Math.abs(rawDelta) >= 40
          ? rawDelta < 0
            ? 1.18
            : 1 / 1.18
          : Math.exp(-rawDelta * 0.006);

      zoomAtPoint(scaleRef.current * factor, e.clientX, e.clientY);
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, [src, zoomAtPoint]);

  // Keyboard shortcuts while lightbox is open
  useEffect(() => {
    if (!src) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        e.stopPropagation();
        zoomAtPoint(scaleRef.current * 1.25);
        return;
      }
      if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        e.stopPropagation();
        zoomAtPoint(scaleRef.current / 1.25);
        return;
      }
      if (e.key === "0") {
        e.preventDefault();
        e.stopPropagation();
        handleResetFit();
        return;
      }
      if (e.key === "1") {
        e.preventDefault();
        e.stopPropagation();
        handleToggleActualSize();
        return;
      }
      if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        e.stopPropagation();
        setRotation((r) => (r + 90) % 360);
      }
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [src, onClose, zoomAtPoint, handleResetFit, handleToggleActualSize]);

  // Global mousemove/mouseup during pan drag
  useEffect(() => {
    if (!dragging) return;
    const onMouseMove = (e: MouseEvent) => {
      const ds = dragStateRef.current;
      if (!ds.active) return;
      const dx = e.clientX - ds.startX;
      const dy = e.clientY - ds.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        ds.moved = true;
      }
      setOffset({
        x: ds.originX + dx,
        y: ds.originY + dy,
      });
    };
    const onMouseUp = () => {
      dragStateRef.current.active = false;
      setDragging(false);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [dragging]);

  if (!src) return null;

  const zoomPct = Math.round(scale * 100);
  const canPan = scale > 1.01;

  return (
    <div
      ref={containerRef}
      data-docrun-image-lightbox="true"
      role="dialog"
      aria-modal="true"
      aria-label={alt || "图片预览"}
      onClick={() => {
        if (dragStateRef.current.moved) {
          dragStateRef.current.moved = false;
          return;
        }
        onClose();
      }}
      onTouchStart={(e) => {
        if (e.touches.length === 2) {
          const dx = e.touches[0].clientX - e.touches[1].clientX;
          const dy = e.touches[0].clientY - e.touches[1].clientY;
          pinchRef.current = {
            active: true,
            startDist: Math.hypot(dx, dy) || 1,
            startScale: scaleRef.current,
          };
        }
      }}
      onTouchMove={(e) => {
        if (pinchRef.current.active && e.touches.length === 2) {
          const dx = e.touches[0].clientX - e.touches[1].clientX;
          const dy = e.touches[0].clientY - e.touches[1].clientY;
          const dist = Math.hypot(dx, dy);
          const ratio = dist / pinchRef.current.startDist;
          const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          zoomAtPoint(pinchRef.current.startScale * ratio, midX, midY);
        }
      }}
      onTouchEnd={() => {
        pinchRef.current.active = false;
      }}
      className="fixed inset-0 z-[90] flex select-none items-center justify-center overflow-hidden bg-slate-950/88 backdrop-blur-sm"
    >
      {/* Top Bar: Alt / Dimensions (left) + Close (right) */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="pointer-events-none absolute inset-x-4 top-4 z-20 flex items-center justify-between gap-3"
      >
        <div className="pointer-events-auto flex max-w-[70vw] items-center gap-2 rounded-full border border-slate-700/80 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 shadow-lg backdrop-blur">
          <span className="truncate">{alt || "图片预览"}</span>
          {naturalSize && (
            <span className="shrink-0 font-mono text-[10.5px] text-slate-400">
              {naturalSize.w}×{naturalSize.h}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="pointer-events-auto flex h-9 w-9 items-center justify-center rounded-full border border-slate-700/80 bg-slate-900/90 text-slate-200 shadow-lg backdrop-blur transition hover:bg-slate-800 hover:text-white"
          title="关闭预览 (Esc)"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Image Stage */}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        draggable={false}
        onLoad={(e) => {
          const el = e.currentTarget;
          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
            setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (dragStateRef.current.moved) {
            dragStateRef.current.moved = false;
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (scaleRef.current > 1.05) {
            handleResetFit();
          } else {
            zoomAtPoint(2.2, e.clientX, e.clientY);
          }
        }}
        onMouseDown={(e) => {
          if (e.button !== 0 || !canPan) return;
          e.preventDefault();
          e.stopPropagation();
          dragStateRef.current = {
            active: true,
            moved: false,
            startX: e.clientX,
            startY: e.clientY,
            originX: offsetRef.current.x,
            originY: offsetRef.current.y,
          };
          setDragging(true);
        }}
        style={
          fittedBase
            ? {
                width: `${Math.round(fittedBase.w * scale)}px`,
                height: `${Math.round(fittedBase.h * scale)}px`,
                maxWidth: "none",
                maxHeight: "none",
                transform: `translate3d(${offset.x}px, ${offset.y}px, 0) rotate(${rotation}deg)`,
                transition: dragging
                  ? "none"
                  : "width 90ms ease-out, height 90ms ease-out, transform 90ms ease-out",
              }
            : {
                transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
                transition: dragging ? "none" : "transform 110ms ease-out",
              }
        }
        className={`shrink-0 rounded-xl border border-slate-700/60 object-contain shadow-2xl ${
          fittedBase ? "" : "max-h-[84vh] max-w-[90vw]"
        } ${
          canPan
            ? dragging
              ? "cursor-grabbing"
              : "cursor-grab"
            : "cursor-zoom-in"
        }`}
      />

      {/* Bottom Floating Zoom & Rotate Controls */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full border border-slate-700/85 bg-slate-900/92 px-2.5 py-1.5 text-xs text-slate-200 shadow-2xl backdrop-blur"
      >
        <button
          type="button"
          disabled={scale <= MIN_SCALE}
          onClick={() => zoomAtPoint(scaleRef.current / 1.25)}
          className="rounded-full p-1.5 text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-35"
          title="缩小 (- / 滚轮向下)"
        >
          <ZoomOut className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={handleResetFit}
          className="min-w-[52px] rounded-full px-2 py-1 text-center font-mono text-[11.5px] font-medium tabular-nums text-slate-100 transition hover:bg-slate-800"
          title="点击适应窗口 (0)"
        >
          {zoomPct}%
        </button>

        <button
          type="button"
          disabled={scale >= MAX_SCALE}
          onClick={() => zoomAtPoint(scaleRef.current * 1.25)}
          className="rounded-full p-1.5 text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-35"
          title="放大 (+ / 滚轮向上)"
        >
          <ZoomIn className="h-4 w-4" />
        </button>

        <span className="mx-0.5 h-4 w-px bg-slate-700/80" />

        <button
          type="button"
          onClick={handleToggleActualSize}
          className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white"
          title="切换 1:1 原始像素 / 适应窗口 (1)"
        >
          {scale > 1.05 ? (
            <Minimize2 className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}
          <span className="hidden sm:inline">
            {scale > 1.05 ? "适应" : "1:1"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setRotation((r) => (r + 90) % 360)}
          className="rounded-full p-1.5 text-slate-300 transition hover:bg-slate-800 hover:text-white"
          title="顺时针旋转 90° (R)"
        >
          <RotateCw className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

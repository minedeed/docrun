import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

/** Upper bound of candidate items rendered per page while measuring. */
const MAX_CANDIDATES = 24;

export interface FitPager {
  /** Attach as `ref` to the element whose direct children are the paged items. */
  listRef: (el: HTMLElement | null) => void;
  /** Slice `[start, end)` of the full list to render (includes hidden overflow candidates). */
  start: number;
  end: number;
  /** Number of items that fully fit on the current page (always >= 1 when items exist). */
  fit: number;
  /** 0-based current page index. */
  page: number;
  /** Estimated total pages based on the current fit (exact once you reach the end). */
  totalPages: number;
  canPrev: boolean;
  canNext: boolean;
  /** Whether any paging controls are needed. */
  paged: boolean;
  next: () => void;
  prev: () => void;
  step: (delta: number) => void;
  /** Props for the i-th rendered item (local index within `[start, end)`). */
  itemProps: (localIndex: number) => {
    "data-fit-item": true;
    "aria-hidden"?: true;
    style?: { visibility: "hidden" };
  };
}

export interface MeasureInput {
  /** Bottom edge (px) of the usable viewport area. */
  limit: number;
  /** Bottom edges (px) of rendered candidate items in render order. */
  itemBottoms: number[];
}

/** Count leading items whose bottom edge lies within the viewport (min 1 when any exist). */
export function countFittingItems({ limit, itemBottoms }: MeasureInput): number {
  let n = 0;
  for (const bottom of itemBottoms) {
    if (bottom <= limit + 1) n += 1;
    else break;
  }
  return itemBottoms.length === 0 ? 0 : Math.max(1, n);
}

/**
 * Content-aware pagination for E-Ink list views.
 *
 * Instead of a fixed page size (which clips items that don't fit and makes
 * "next page" skip them), this measures how many rendered items fully fit in
 * the viewport and starts the next page at the first item that didn't fit.
 * Partially visible trailing items are hidden so cards are never cut in half.
 */
export function useFitPager(
  total: number,
  enabled: boolean,
  viewportRef: RefObject<HTMLElement | null>,
  resetKey: string,
  measureKey: string | number = 0
): FitPager {
  const listRef = useRef<HTMLElement | null>(null);
  const [listMountedNonce, setListMountedNonce] = useState(0);
  const setListRef = useCallback((el: HTMLElement | null) => {
    const changed = listRef.current !== el;
    listRef.current = el;
    if (changed && el) {
      setListMountedNonce((n) => n + 1);
    }
  }, []);
  const [starts, setStarts] = useState<number[]>([0]);
  const [fit, setFit] = useState<number>(MAX_CANDIDATES);
  const [vpSize, setVpSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Back to the first page whenever the underlying list identity changes (filters, feed).
  useEffect(() => {
    setStarts([0]);
  }, [resetKey]);

  // If items were removed so the current page start no longer exists, step back.
  const rawStart = starts[starts.length - 1] ?? 0;
  useEffect(() => {
    if (total > 0 && rawStart >= total) {
      setStarts((s) => {
        const kept = s.filter((x) => x < total);
        return kept.length > 0 ? kept : [0];
      });
    }
  }, [rawStart, total]);

  const start = enabled ? Math.min(rawStart, Math.max(0, total - 1)) : 0;
  const renderCount = enabled
    ? Math.min(MAX_CANDIDATES, Math.max(0, total - start))
    : total;
  const end = start + renderCount;
  const effectiveFit =
    renderCount === 0 ? 0 : Math.max(1, Math.min(fit, renderCount));

  // Observe ONLY the viewport container (never the list itself, avoiding resize feedback loops).
  // Re-attaches automatically whenever the list mounts (e.g. switching tabs into RSS/books).
  useEffect(() => {
    if (!enabled || typeof ResizeObserver === "undefined") return;
    const vp = viewportRef.current;
    if (!vp) return;
    const syncSize = () => {
      const w = Math.round(vp.clientWidth);
      const h = Math.round(vp.clientHeight);
      if (w <= 0 || h <= 0) return;
      setVpSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [enabled, viewportRef, listMountedNonce, measureKey]);

  // Measure synchronously before paint ONLY when inputs that can affect card layout change.
  useLayoutEffect(() => {
    if (!enabled) return;
    const vp = viewportRef.current;
    const list = listRef.current;
    if (!vp || !list) return;
    const vr = vp.getBoundingClientRect();
    if (vr.height <= 0) return;
    const cs = getComputedStyle(vp);
    const limit =
      vr.bottom -
      (parseFloat(cs.paddingBottom) || 0) -
      (parseFloat(cs.borderBottomWidth) || 0);
    const itemBottoms = Array.from(
      list.querySelectorAll<HTMLElement>(":scope > [data-fit-item]")
    ).map((el) => el.getBoundingClientRect().bottom);
    if (itemBottoms.length === 0) return;
    const next = countFittingItems({ limit, itemBottoms });
    setFit((prev) => (prev === next ? prev : next));
  }, [enabled, viewportRef, start, renderCount, resetKey, measureKey, listMountedNonce, vpSize.w, vpSize.h]);

  const canPrev = enabled && starts.length > 1;
  const canNext = enabled && start + effectiveFit < total;
  const page = starts.length - 1;
  const totalPages =
    !enabled || total === 0
      ? 1
      : page + Math.max(1, Math.ceil((total - start) / Math.max(1, effectiveFit)));

  const next = useCallback(() => {
    if (!canNext) return;
    setStarts((s) => [...s, start + effectiveFit]);
  }, [canNext, start, effectiveFit]);

  const prev = useCallback(() => {
    setStarts((s) => (s.length > 1 ? s.slice(0, -1) : s));
  }, []);

  const step = useCallback(
    (delta: number) => {
      if (delta > 0) next();
      else if (delta < 0) prev();
    },
    [next, prev]
  );

  const itemProps = useCallback(
    (localIndex: number) =>
      enabled && localIndex >= effectiveFit
        ? {
            "data-fit-item": true as const,
            "aria-hidden": true as const,
            style: { visibility: "hidden" as const },
          }
        : { "data-fit-item": true as const },
    [enabled, effectiveFit]
  );

  return {
    listRef: setListRef,
    start,
    end,
    fit: effectiveFit,
    page,
    totalPages,
    canPrev,
    canNext,
    paged: canPrev || canNext,
    next,
    prev,
    step,
    itemProps,
  };
}

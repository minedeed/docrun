import { isEinkEdition } from "./themes";

/**
 * Cross-platform double-tap detector for Mobile & E-Ink fullscreen reading mode.
 * Works reliably across touch events, Shadow DOM chapters, and WebView where
 * `touch-action: manipulation` can suppress native `dblclick`.
 */

export interface DoubleTapTracker {
  recordTap: (x: number, y: number, now?: number) => boolean;
  /** True when a first tap was recorded within the double-tap window. */
  isPending: (now?: number) => boolean;
  reset: () => void;
}

export function createDoubleTapTracker(options?: {
  maxDelayMs?: number;
  maxDistancePx?: number;
}): DoubleTapTracker {
  const maxDelayMs = options?.maxDelayMs ?? 340;
  const maxDistancePx = options?.maxDistancePx ?? 36;
  let last: { x: number; y: number; time: number } | null = null;

  return {
    recordTap(x: number, y: number, now = Date.now()): boolean {
      if (last) {
        const dt = now - last.time;
        const dx = x - last.x;
        const dy = y - last.y;
        const dist = Math.hypot(dx, dy);
        if (dt >= 25 && dt <= maxDelayMs && dist <= maxDistancePx) {
          last = null;
          return true;
        }
      }
      last = { x, y, time: now };
      return false;
    },
    isPending(now = Date.now()): boolean {
      if (!last) return false;
      const dt = now - last.time;
      return dt >= 0 && dt <= maxDelayMs;
    },
    reset() {
      last = null;
    },
  };
}

/**
 * True on Mobile (< 1024px or Android WebView) and DocRun Ink (any viewport width,
 * including 10.3"/13.3" landscape E-Ink tablets). False on wide desktop monitors so
 * desktop double-click retains normal word selection.
 */
export function isDoubleTapFullscreenContext(): boolean {
  if (typeof window === "undefined") return false;
  if (isEinkEdition()) return true;
  if ((window as unknown as { DocRunAndroid?: unknown }).DocRunAndroid) {
    return true;
  }
  return window.innerWidth < 1024;
}

const INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, label, summary, pre, code, mark, [role="button"], [data-no-doubletap]';

/**
 * Returns true if the tap target is an interactive widget/code/link that should
 * keep its own click behavior rather than toggling fullscreen reading mode.
 */
export function isDoubleTapExcludedTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element)) return false;
  return Boolean(target.closest(INTERACTIVE_SELECTOR));
}

/**
 * Dismiss any accidental word selection and virtual keyboard after a double-tap
 * fullscreen toggle (including a rAF pass for WebView/contenteditable timing).
 */
export function clearDoubleTapArtifacts(): void {
  if (typeof window === "undefined") return;
  try {
    window.getSelection()?.removeAllRanges();
  } catch {
    // ignore
  }
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) {
    active.blur();
  }
  window.requestAnimationFrame(() => {
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    const cur = document.activeElement;
    if (cur instanceof HTMLElement && cur !== document.body) {
      cur.blur();
    }
  });
}

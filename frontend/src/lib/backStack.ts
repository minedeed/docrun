import { useEffect, useRef } from "react";

/**
 * In-app back stack for the Android system back gesture / button.
 *
 * Each UI layer that can be "closed" (menus, modals, an open book, an article,
 * a secondary tab) registers a handler while it is open. A back press closes
 * only the topmost layer: highest priority first, then most recently opened.
 * When the stack is empty the system handles back itself (predictive
 * back-to-home animation / leaving the app).
 */
export const BackPriority = {
  /** Secondary bottom tab -> home tab. */
  Tab: 0,
  /** Opened content inside a tab: book, article. */
  Content: 10,
  /** Panels layered on content: book TOC, preset catalog. */
  Panel: 20,
  /** Menus, drawers, modals, popovers. */
  Overlay: 100,
} as const;

interface Entry {
  priority: number;
  seq: number;
  run: () => void;
}

const entries = new Set<Entry>();
const listeners = new Set<(hasEntries: boolean) => void>();
let seqCounter = 0;

function notify(): void {
  const has = entries.size > 0;
  for (const fn of listeners) fn(has);
}

/** Register a back handler. Returns an unregister function. */
export function pushBackHandler(priority: number, run: () => void): () => void {
  const entry: Entry = { priority, seq: ++seqCounter, run };
  entries.add(entry);
  notify();
  return () => {
    if (entries.delete(entry)) notify();
  };
}

/** Close the topmost layer. Returns false when there is nothing to go back to. */
export function dispatchBack(): boolean {
  let top: Entry | null = null;
  for (const e of entries) {
    if (
      !top ||
      e.priority > top.priority ||
      (e.priority === top.priority && e.seq > top.seq)
    ) {
      top = e;
    }
  }
  if (!top) return false;
  top.run();
  return true;
}

export function hasBackHandlers(): boolean {
  return entries.size > 0;
}

/** Subscribe to "stack empty / non-empty" changes. Returns an unsubscribe function. */
export function subscribeBackStack(fn: (hasEntries: boolean) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Register `handler` on the back stack while `active` is true. */
export function useBackHandler(
  active: boolean,
  handler: () => void,
  priority: number = BackPriority.Content
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    if (!active) return;
    return pushBackHandler(priority, () => handlerRef.current());
  }, [active, priority]);
}

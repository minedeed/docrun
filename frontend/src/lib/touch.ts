import type React from "react";

export interface ContextPointEvent {
  clientX: number;
  clientY: number;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

/**
 * Mobile touch long-press helper (~520ms) that triggers custom context menus
 * on Android/iOS touchscreens while cancelling cleanly if the user scrolls or lifts early.
 */
export function createLongPressHandlers(
  onLongPress: (x: number, y: number) => void,
  delayMs = 520
): Pick<
  React.HTMLAttributes<HTMLElement>,
  "onTouchStart" | "onTouchMove" | "onTouchEnd" | "onTouchCancel"
> {
  let timer: number | null = null;
  let startX = 0;
  let startY = 0;

  const cancel = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };

  return {
    onTouchStart: (e) => {
      if (e.touches.length !== 1) {
        cancel();
        return;
      }
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      cancel();
      timer = window.setTimeout(() => {
        timer = null;
        onLongPress(startX, startY);
      }, delayMs);
    },
    onTouchMove: (e) => {
      if (timer === null || e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (
        Math.abs(touch.clientX - startX) > 10 ||
        Math.abs(touch.clientY - startY) > 10
      ) {
        cancel();
      }
    },
    onTouchEnd: cancel,
    onTouchCancel: cancel,
  };
}

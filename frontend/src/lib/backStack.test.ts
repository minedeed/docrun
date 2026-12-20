import { afterEach, describe, expect, it } from "vitest";
import {
  BackPriority,
  dispatchBack,
  hasBackHandlers,
  pushBackHandler,
  subscribeBackStack,
} from "./backStack";

const cleanups: Array<() => void> = [];
function push(priority: number, run: () => void) {
  const off = pushBackHandler(priority, run);
  cleanups.push(off);
  return off;
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe("in-app back stack (Android back gesture)", () => {
  it("returns false when nothing is open so the system can leave the app", () => {
    expect(hasBackHandlers()).toBe(false);
    expect(dispatchBack()).toBe(false);
  });

  it("closes the highest-priority layer first regardless of open order", () => {
    const log: string[] = [];
    push(BackPriority.Overlay, () => log.push("drawer"));
    push(BackPriority.Tab, () => log.push("tab"));
    push(BackPriority.Content, () => log.push("book"));
    expect(dispatchBack()).toBe(true);
    expect(log).toEqual(["drawer"]);
  });

  it("among equal priority, closes the most recently opened layer", () => {
    const log: string[] = [];
    push(BackPriority.Overlay, () => log.push("menu"));
    push(BackPriority.Overlay, () => log.push("settings"));
    dispatchBack();
    expect(log).toEqual(["settings"]);
  });

  it("walks back layer by layer as each handler unregisters itself", () => {
    const log: string[] = [];
    let offBook = () => {};
    let offTab = () => {};
    offTab = push(BackPriority.Tab, () => {
      log.push("tab->home");
      offTab();
    });
    offBook = push(BackPriority.Content, () => {
      log.push("book->shelf");
      offBook();
    });
    expect(dispatchBack()).toBe(true);
    expect(dispatchBack()).toBe(true);
    expect(dispatchBack()).toBe(false);
    expect(log).toEqual(["book->shelf", "tab->home"]);
  });

  it("notifies subscribers when the stack becomes empty / non-empty", () => {
    const states: boolean[] = [];
    const unsub = subscribeBackStack((has) => states.push(has));
    const off = pushBackHandler(BackPriority.Content, () => {});
    off();
    unsub();
    expect(states).toEqual([true, false]);
  });
});

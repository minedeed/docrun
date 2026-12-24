import { describe, expect, it } from "vitest";
import { createDoubleTapTracker } from "./doubleTap";

describe("createDoubleTapTracker", () => {
  it("triggers on two quick nearby taps and resets to prevent triple-tap double toggle", () => {
    const tracker = createDoubleTapTracker({ maxDelayMs: 340, maxDistancePx: 36 });
    expect(tracker.recordTap(120, 200, 1000)).toBe(false);
    expect(tracker.recordTap(130, 205, 1180)).toBe(true);
    // Third tap immediately after should start a fresh pair, not toggle back immediately
    expect(tracker.recordTap(130, 205, 1280)).toBe(false);
  });

  it("ignores taps that are too slow or too far apart", () => {
    const tracker = createDoubleTapTracker({ maxDelayMs: 340, maxDistancePx: 36 });
    expect(tracker.recordTap(100, 100, 1000)).toBe(false);
    expect(tracker.recordTap(102, 102, 1500)).toBe(false);
    expect(tracker.recordTap(200, 102, 1600)).toBe(false);
  });

  it("respects explicit reset (e.g. after scroll or swipe) and reports isPending", () => {
    const tracker = createDoubleTapTracker({ maxDelayMs: 340 });
    expect(tracker.isPending(1000)).toBe(false);
    expect(tracker.recordTap(100, 100, 1000)).toBe(false);
    expect(tracker.isPending(1150)).toBe(true);
    expect(tracker.isPending(1400)).toBe(false);
    tracker.reset();
    expect(tracker.isPending(1150)).toBe(false);
    expect(tracker.recordTap(100, 100, 1150)).toBe(false);
  });
});

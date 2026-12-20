import { describe, expect, it } from "vitest";
import { countFittingItems } from "./useFitPager";

describe("countFittingItems (E-Ink content-aware pagination)", () => {
  it("counts only items whose bottom edge lies inside the viewport", () => {
    // Viewport ends at 600px; cards 1-4 fit, card 5 is cut off, card 6 is fully below.
    expect(
      countFittingItems({ limit: 600, itemBottoms: [150, 300, 450, 590, 740, 890] })
    ).toBe(4);
  });

  it("stops at the first item that overflows, even if a later one would fit", () => {
    expect(countFittingItems({ limit: 500, itemBottoms: [200, 520, 480] })).toBe(1);
  });

  it("always advances by at least one item when a single card is taller than the viewport", () => {
    expect(countFittingItems({ limit: 300, itemBottoms: [900, 1200] })).toBe(1);
  });

  it("tolerates sub-pixel rounding at the boundary", () => {
    expect(countFittingItems({ limit: 600, itemBottoms: [300, 600.6] })).toBe(2);
  });

  it("returns 0 when there are no items", () => {
    expect(countFittingItems({ limit: 600, itemBottoms: [] })).toBe(0);
  });

  it("covers every item exactly once across pages (no skipped news)", () => {
    // Simulate 53 variable-height cards paged through a 600px viewport.
    const heights = Array.from({ length: 53 }, (_, i) => 140 + ((i * 37) % 90));
    const seen: number[] = [];
    let start = 0;
    while (start < heights.length) {
      let y = 0;
      const bottoms = heights.slice(start, start + 40).map((h) => (y += h + 8) - 8);
      const fit = countFittingItems({ limit: 600, itemBottoms: bottoms });
      for (let i = 0; i < fit; i += 1) seen.push(start + i);
      start += fit;
    }
    expect(seen).toEqual(heights.map((_, i) => i));
  });
});

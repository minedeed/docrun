import { ChevronLeft, ChevronRight, Columns2, ScrollText } from "lucide-react";
import { useDocRunStore } from "../store/docrunStore";

interface EinkSidePageButtonsProps {
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  prevLabel?: string;
  nextLabel?: string;
}

/**
 * Compact high-contrast [ 翻页 | 滑动 ] switcher for E-Ink skin / DocRun Ink.
 * Both modes keep zero CSS/JS animations and zero cursor blink;
 * "翻页" uses instant page jumps + side buttons, while "滑动" allows normal vertical scrolling.
 */
export function EinkNavModeToggle({ compact = false }: { compact?: boolean }) {
  const mode = useDocRunStore((s) => s.settings.einkNavMode);
  const updateSettings = useDocRunStore((s) => s.updateSettings);

  return (
    <div
      className="inline-flex shrink-0 items-center rounded-md border border-black bg-white p-0.5 text-[11px]"
      title="水墨屏浏览方式：翻页（瞬时翻页无滚动） / 滑动（普通滑动且极简无动画）"
    >
      <button
        type="button"
        onClick={() => updateSettings({ einkNavMode: "paginated" })}
        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
          mode === "paginated"
            ? "bg-black text-white"
            : "bg-white text-black"
        }`}
      >
        <Columns2 className="h-3 w-3" />
        <span>{compact ? "翻页" : "翻页"}</span>
      </button>
      <button
        type="button"
        onClick={() => updateSettings({ einkNavMode: "scroll" })}
        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
          mode === "scroll"
            ? "bg-black text-white"
            : "bg-white text-black"
        }`}
      >
        <ScrollText className="h-3 w-3" />
        <span>{compact ? "滑动" : "滑动"}</span>
      </button>
    </div>
  );
}

/**
 * Dedicated high-contrast left/right edge page-turn buttons designed for E-Ink displays.
 * Zero shadows, zero transitions, instant black/white press feedback, thumb-friendly placement.
 */
export default function EinkSidePageButtons({
  canPrev,
  canNext,
  onPrev,
  onNext,
  prevLabel = "上一页",
  nextLabel = "下一页",
}: EinkSidePageButtonsProps) {
  return (
    <>
      <button
        type="button"
        disabled={!canPrev}
        aria-label={prevLabel}
        title={prevLabel}
        onClick={(e) => {
          e.stopPropagation();
          onPrev();
        }}
        className="absolute left-0 top-[56%] z-10 hidden h-16 w-8 -translate-y-1/2 items-center justify-center rounded-r-xl border-2 border-l-0 border-black bg-white text-black active:bg-black active:text-white disabled:pointer-events-none disabled:opacity-20 sm:flex"
      >
        <ChevronLeft className="h-5 w-5" strokeWidth={2.5} />
      </button>
      <button
        type="button"
        disabled={!canNext}
        aria-label={nextLabel}
        title={nextLabel}
        onClick={(e) => {
          e.stopPropagation();
          onNext();
        }}
        className="absolute right-0 top-[56%] z-10 hidden h-16 w-8 -translate-y-1/2 items-center justify-center rounded-l-xl border-2 border-r-0 border-black bg-white text-black active:bg-black active:text-white disabled:pointer-events-none disabled:opacity-20 sm:flex"
      >
        <ChevronRight className="h-5 w-5" strokeWidth={2.5} />
      </button>
    </>
  );
}

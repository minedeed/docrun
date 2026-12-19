import { ChevronLeft, ChevronRight } from "lucide-react";

interface EinkSidePageButtonsProps {
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  prevLabel?: string;
  nextLabel?: string;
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
        className="absolute left-0 top-[56%] z-10 flex h-16 w-8 -translate-y-1/2 items-center justify-center rounded-r-xl border-2 border-l-0 border-black bg-white text-black active:bg-black active:text-white disabled:pointer-events-none disabled:opacity-20"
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
        className="absolute right-0 top-[56%] z-10 flex h-16 w-8 -translate-y-1/2 items-center justify-center rounded-l-xl border-2 border-r-0 border-black bg-white text-black active:bg-black active:text-white disabled:pointer-events-none disabled:opacity-20"
      >
        <ChevronRight className="h-5 w-5" strokeWidth={2.5} />
      </button>
    </>
  );
}

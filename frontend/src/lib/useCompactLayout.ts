import { useEffect, useState } from "react";

/** Width below which the phone / narrow-tablet layout (bottom tab bar) is used. */
export const COMPACT_LAYOUT_MAX_WIDTH = 1024;

function readCompact(): boolean {
  return typeof window !== "undefined" && window.innerWidth < COMPACT_LAYOUT_MAX_WIDTH;
}

/** True while the app renders its phone / narrow-tablet layout (< lg). */
export function useIsCompactLayout(): boolean {
  const [compact, setCompact] = useState(readCompact);
  useEffect(() => {
    const onResize = () => setCompact(readCompact());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return compact;
}

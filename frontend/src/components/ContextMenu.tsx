import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight } from "lucide-react";

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  danger?: boolean;
  dividerAfter?: boolean;
  children?: ContextMenuItem[];
  onClick?: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export default function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: menu?.x ?? 0,
    top: menu?.y ?? 0,
  });
  const [openSubId, setOpenSubId] = useState<string | null>(null);
  const [flipSubLeft, setFlipSubLeft] = useState(false);

  useEffect(() => {
    setOpenSubId(null);
  }, [menu]);

  // Measure and clamp position inside the viewport so the menu never clips off-screen
  useLayoutEffect(() => {
    if (!menu || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = menu.x;
    let top = menu.y;
    if (left + rect.width + pad > vw) {
      left = Math.max(pad, vw - rect.width - pad);
    }
    if (top + rect.height + pad > vh) {
      top = Math.max(pad, vh - rect.height - pad);
    }
    setPos({ left, top });
    setFlipSubLeft(left + rect.width + 220 > vw);
  }, [menu]);

  // Dismiss on outside click, right-click elsewhere, Escape, resize, or scroll
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && rootRef.current.contains(e.target as Node)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const onDismiss = () => onClose();

    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
    };
  }, [menu, onClose]);

  if (!menu || menu.items.length === 0) return null;

  const trigger = (item: ContextMenuItem) => {
    if (item.disabled || !item.onClick) return;
    onClose();
    item.onClick();
  };

  return createPortal(
    <div
      ref={rootRef}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="docrun-popover docrun-menu-pop fixed z-[100] min-w-[200px] w-max select-none rounded-lg border border-slate-700/80 p-1 text-xs backdrop-blur"
    >
      {menu.items.map((item) => {
        const hasChildren = Boolean(item.children && item.children.length > 0);
        const subOpen = hasChildren && openSubId === item.id;
        return (
          <div
            key={item.id}
            className="relative"
            onMouseEnter={() => setOpenSubId(hasChildren ? item.id : null)}
          >
            <button
              type="button"
              disabled={item.disabled}
              onClick={() => {
                if (hasChildren) {
                  setOpenSubId((prev) => (prev === item.id ? null : item.id));
                } else {
                  trigger(item);
                }
              }}
              className={`flex w-full items-center justify-between gap-4 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left transition ${
                item.disabled
                  ? "cursor-not-allowed text-slate-600"
                  : item.danger
                    ? "text-rose-400 hover:bg-rose-500/15"
                    : subOpen
                      ? "bg-sky-500/20 text-sky-200"
                      : "text-slate-200 hover:bg-sky-500/20 hover:text-sky-100"
              }`}
            >
              <span className="flex items-center gap-2">
                {item.icon && (
                  <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center opacity-80">
                    {item.icon}
                  </span>
                )}
                <span>{item.label}</span>
              </span>
              {hasChildren ? (
                <ChevronRight className="h-3.5 w-3.5 opacity-60" />
              ) : (
                item.shortcut && (
                  <span className="font-mono text-[10px] text-slate-500">
                    {item.shortcut}
                  </span>
                )
              )}
            </button>

            {subOpen && item.children && (
              <div
                className={`absolute top-0 z-[101] ${
                  flipSubLeft ? "right-full pr-1" : "left-full pl-1"
                }`}
              >
                <div className="docrun-popover min-w-[184px] w-max rounded-lg border border-slate-700/80 p-1 backdrop-blur">
                  {item.children.map((sub) => (
                    <div key={sub.id}>
                      <button
                        type="button"
                        disabled={sub.disabled}
                        onClick={() => trigger(sub)}
                        className={`flex w-full items-center justify-between gap-4 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left transition ${
                          sub.disabled
                            ? "cursor-not-allowed text-slate-600"
                            : sub.danger
                              ? "text-rose-400 hover:bg-rose-500/15"
                              : "text-slate-200 hover:bg-sky-500/20 hover:text-sky-100"
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          {sub.icon && (
                            <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center opacity-80">
                              {sub.icon}
                            </span>
                          )}
                          <span>{sub.label}</span>
                        </span>
                        {sub.shortcut && (
                          <span className="font-mono text-[10px] text-slate-500">
                            {sub.shortcut}
                          </span>
                        )}
                      </button>
                      {sub.dividerAfter && (
                        <div className="my-1 border-t border-slate-800" />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {item.dividerAfter && (
              <div className="my-1 border-t border-slate-800" />
            )}
          </div>
        );
      })}
    </div>,
    document.body
  );
}

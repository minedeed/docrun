import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  Check,
  ChevronDown,
  CornerDownRight,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderRoot,
  Search,
  X,
} from "lucide-react";
import {
  buildFolderTreeOptions,
  getFolderBreadcrumbPath,
  hasDuplicateSiblingFolder,
  type AiFolder,
  type FolderTreeOption,
} from "../../lib/aiWorkbenchHelpers";

interface CreateFolderModalProps {
  open: boolean;
  initialParentId: string | null;
  folders: AiFolder[];
  onClose: () => void;
  onConfirm: (parentId: string | null, name: string) => void;
}

type ParentPickerItem =
  | { kind: "root"; id: null; label: string }
  | { kind: "folder"; id: string; option: FolderTreeOption };

interface DropdownRect {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
  placement: "bottom" | "top";
}

export default function CreateFolderModal({
  open,
  initialParentId,
  folders,
  onClose,
  onConfirm,
}: CreateFolderModalProps) {
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState<string | null>(initialParentId);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [dropdownRect, setDropdownRect] = useState<DropdownRect | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const foldersRef = useRef(folders);
  foldersRef.current = folders;

  useEffect(() => {
    if (!open) {
      setDropdownOpen(false);
      setSearchQuery("");
      return;
    }
    setName("");
    setDropdownOpen(false);
    setSearchQuery("");
    const validInitial =
      initialParentId && foldersRef.current.some((f) => f.id === initialParentId)
        ? initialParentId
        : null;
    setParentId(validInitial);
    // Focus after context menu finishes closing so cursor lands directly in the input
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, initialParentId]);

  const folderOptions = useMemo(
    () => buildFolderTreeOptions(folders),
    [folders]
  );

  const showSearch = folderOptions.length > 6;

  const pickerItems = useMemo<ParentPickerItem[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const items: ParentPickerItem[] = [];
    const rootMatches =
      !q ||
      "根目录".includes(q) ||
      "顶层".includes(q) ||
      "root".includes(q);
    if (rootMatches) {
      items.push({ kind: "root", id: null, label: "根目录" });
    }
    for (const opt of folderOptions) {
      if (
        !q ||
        opt.name.toLowerCase().includes(q) ||
        opt.pathLabel.toLowerCase().includes(q)
      ) {
        items.push({ kind: "folder", id: opt.id, option: opt });
      }
    }
    return items;
  }, [folderOptions, searchQuery]);

  const selectedFolderOption = useMemo(
    () => (parentId ? folderOptions.find((f) => f.id === parentId) ?? null : null),
    [folderOptions, parentId]
  );

  const locationBreadcrumb = useMemo(
    () => getFolderBreadcrumbPath(folders, parentId),
    [folders, parentId]
  );

  const updateDropdownPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const gap = 6;
    const margin = 12;
    const spaceBelow = viewportHeight - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
    const available = openUpward ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(120, Math.min(264, Math.floor(available)));

    if (openUpward) {
      setDropdownRect({
        left: rect.left,
        width: rect.width,
        bottom: viewportHeight - rect.top + gap,
        maxHeight,
        placement: "top",
      });
    } else {
      setDropdownRect({
        left: rect.left,
        width: rect.width,
        top: rect.bottom + gap,
        maxHeight,
        placement: "bottom",
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!dropdownOpen) return;
    updateDropdownPosition();
  }, [dropdownOpen, updateDropdownPosition, pickerItems.length]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const selectedIdx = pickerItems.findIndex((item) => item.id === parentId);
    setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [dropdownOpen, pickerItems, parentId]);

  useEffect(() => {
    if (!dropdownOpen) return;
    if (showSearch) {
      const raf = window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [dropdownOpen, showSearch]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const el = optionRefs.current[highlightedIndex];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [dropdownOpen, highlightedIndex]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        (triggerRef.current && target && triggerRef.current.contains(target)) ||
        (menuRef.current && target && menuRef.current.contains(target))
      ) {
        return;
      }
      setDropdownOpen(false);
      setSearchQuery("");
    };
    const handleViewportChange = () => {
      updateDropdownPosition();
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [dropdownOpen, updateDropdownPosition]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (dropdownOpen) {
          setDropdownOpen(false);
          setSearchQuery("");
          triggerRef.current?.focus();
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, dropdownOpen, onClose]);

  const selectParent = useCallback((nextParentId: string | null) => {
    setParentId(nextParentId);
    setDropdownOpen(false);
    setSearchQuery("");
    triggerRef.current?.focus();
  }, []);

  const handlePickerKeyDown = useCallback(
    (e: React.KeyboardEvent, inSearchInput = false) => {
      if (e.nativeEvent.isComposing) return;
      if (!dropdownOpen) {
        if (
          e.key === "ArrowDown" ||
          e.key === "ArrowUp" ||
          e.key === "Enter" ||
          e.key === " "
        ) {
          e.preventDefault();
          setDropdownOpen(true);
        }
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDropdownOpen(false);
        setSearchQuery("");
        triggerRef.current?.focus();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (pickerItems.length > 0) {
          setHighlightedIndex((prev) => (prev + 1) % pickerItems.length);
        }
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (pickerItems.length > 0) {
          setHighlightedIndex(
            (prev) => (prev - 1 + pickerItems.length) % pickerItems.length
          );
        }
        return;
      }
      if (e.key === "Home" && !inSearchInput) {
        e.preventDefault();
        setHighlightedIndex(0);
        return;
      }
      if (e.key === "End" && !inSearchInput) {
        e.preventDefault();
        if (pickerItems.length > 0) {
          setHighlightedIndex(pickerItems.length - 1);
        }
        return;
      }
      if (e.key === "Enter" || (e.key === " " && !inSearchInput)) {
        e.preventDefault();
        const active = pickerItems[highlightedIndex];
        if (active) {
          selectParent(active.id);
        }
      }
    },
    [dropdownOpen, pickerItems, highlightedIndex, selectParent]
  );

  const trimmedName = name.trim();
  const isDuplicate = useMemo(
    () => hasDuplicateSiblingFolder(folders, parentId, trimmedName),
    [folders, parentId, trimmedName]
  );

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (dropdownOpen) {
      setDropdownOpen(false);
      setSearchQuery("");
      return;
    }
    if (!trimmedName || isDuplicate) return;
    onConfirm(parentId, trimmedName);
    onClose();
  };

  const dropdownMenu =
    dropdownOpen && dropdownRect ? (
      <div
        ref={menuRef}
        id="create-folder-parent-listbox"
        role="listbox"
        aria-labelledby="create-folder-parent-label"
        style={{
          left: `${dropdownRect.left}px`,
          width: `${dropdownRect.width}px`,
          top: dropdownRect.top !== undefined ? `${dropdownRect.top}px` : undefined,
          bottom:
            dropdownRect.bottom !== undefined
              ? `${dropdownRect.bottom}px`
              : undefined,
          maxHeight: `${dropdownRect.maxHeight}px`,
          transformOrigin:
            dropdownRect.placement === "top" ? "bottom center" : "top center",
        }}
        className="docrun-popover docrun-menu-pop fixed z-[60] flex flex-col overflow-hidden rounded-xl border border-slate-700/85 p-1.5 text-slate-100"
      >
        {showSearch && (
          <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-slate-700/75 bg-slate-950/90 px-2.5 py-1.5 focus-within:border-amber-500/60">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setHighlightedIndex(0);
              }}
              onKeyDown={(e) => handlePickerKeyDown(e, true)}
              placeholder="搜索目录..."
              className="w-full bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setHighlightedIndex(0);
                  searchInputRef.current?.focus();
                }}
                className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800/70 hover:text-slate-100"
                title="清空搜索"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {pickerItems.length === 0 ? (
            <div className="px-3 py-5 text-center text-xs text-slate-400">
              未找到匹配的目录
            </div>
          ) : (
            pickerItems.map((item, idx) => {
              const isSelected = item.id === parentId;
              const isHighlighted = idx === highlightedIndex;
              const showDividerAfterRoot =
                item.kind === "root" && pickerItems.length > 1;

              if (item.kind === "root") {
                return (
                  <div key="__root__">
                    <button
                      ref={(el) => {
                        optionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onClick={() => selectParent(null)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition active:transform-none ${
                        isSelected
                          ? "bg-amber-500/15 font-medium text-amber-200"
                          : isHighlighted
                            ? "bg-slate-800/70 text-slate-100"
                            : "text-slate-200 hover:bg-slate-800/70 hover:text-slate-100"
                      }`}
                    >
                      <FolderRoot
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isSelected ? "text-amber-400" : "text-slate-400"
                        }`}
                      />
                      <span className="min-w-0 flex-1 truncate">根目录</span>
                      <span className="shrink-0 rounded bg-slate-800/70 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                        顶层
                      </span>
                      {isSelected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      )}
                    </button>
                    {showDividerAfterRoot && (
                      <div className="mx-1.5 my-1 h-px bg-slate-800/80" />
                    )}
                  </div>
                );
              }

              const opt = item.option;
              const indentPx = 10 + Math.min(opt.depth, 5) * 16;

              return (
                <button
                  key={opt.id}
                  ref={(el) => {
                    optionRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  title={opt.pathLabel}
                  style={{ paddingLeft: `${indentPx}px` }}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onClick={() => selectParent(opt.id)}
                  className={`flex w-full items-center gap-2 rounded-lg py-2 pr-2.5 text-left text-xs transition active:transform-none ${
                    isSelected
                      ? "bg-amber-500/15 font-medium text-amber-200"
                      : isHighlighted
                        ? "bg-slate-800/70 text-slate-100"
                        : "text-slate-200 hover:bg-slate-800/70 hover:text-slate-100"
                  }`}
                >
                  {opt.depth > 0 && (
                    <CornerDownRight className="h-3 w-3 shrink-0 text-slate-500/80" />
                  )}
                  {isSelected ? (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{opt.name}</span>
                  {searchQuery.trim() && opt.depth > 0 && (
                    <span className="max-w-[42%] shrink-0 truncate text-[10.5px] font-normal text-slate-400">
                      {opt.pathLabel}
                    </span>
                  )}
                  {isSelected && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    ) : null;

  const modal = (
    <>
      <div
        className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            if (dropdownOpen) {
              setDropdownOpen(false);
              setSearchQuery("");
              return;
            }
            onClose();
          }
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-folder-modal-title"
          className="docrun-popover w-full max-w-md overflow-hidden rounded-2xl border border-slate-700/80 text-slate-100 shadow-2xl"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/35">
                <FolderPlus className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h3
                  id="create-folder-modal-title"
                  className="truncate text-sm font-semibold text-slate-100"
                >
                  {parentId ? "新建子目录" : "新建分组目录"}
                </h3>
                <p
                  className="truncate text-[11px] text-slate-400"
                  title={locationBreadcrumb}
                >
                  位置：{locationBreadcrumb}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              title="关闭 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5 px-4 py-4">
            {/* Folder Name */}
            <div className="space-y-1.5">
              <label
                htmlFor="create-folder-name-input"
                className="block text-[11.5px] font-medium text-slate-300"
              >
                目录名称 <span className="text-rose-400">*</span>
              </label>
              <input
                ref={inputRef}
                id="create-folder-name-input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    onClose();
                  }
                }}
                placeholder="输入分组目录名（如 公司项目 / 前端）"
                className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 transition focus:border-amber-500/60 focus:ring-2 focus:ring-amber-500/15 focus:outline-none"
              />
              {isDuplicate && (
                <div className="flex items-center gap-1.5 text-[11px] text-rose-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>当前位置已存在同名目录「{trimmedName}」</span>
                </div>
              )}
            </div>

            {/* Parent Folder Picker (custom theme-adaptive dropdown) */}
            {folderOptions.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    id="create-folder-parent-label"
                    htmlFor="create-folder-parent-trigger"
                    className="flex items-center gap-1.5 text-[11.5px] font-medium text-slate-300"
                  >
                    <Folder className="h-3.5 w-3.5 text-amber-400/90" />
                    <span>所属目录</span>
                  </label>
                  {parentId && (
                    <button
                      type="button"
                      onClick={() => {
                        setParentId(null);
                        setDropdownOpen(false);
                        setSearchQuery("");
                      }}
                      className="text-[11px] text-slate-400 transition hover:text-amber-400"
                    >
                      回到根目录
                    </button>
                  )}
                </div>

                <button
                  ref={triggerRef}
                  id="create-folder-parent-trigger"
                  type="button"
                  role="combobox"
                  aria-haspopup="listbox"
                  aria-expanded={dropdownOpen}
                  aria-controls="create-folder-parent-listbox"
                  aria-labelledby="create-folder-parent-label"
                  onClick={() => setDropdownOpen((prev) => !prev)}
                  onKeyDown={(e) => handlePickerKeyDown(e, false)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg border bg-slate-950 px-3 py-2 text-left text-xs text-slate-100 transition focus:outline-none active:transform-none ${
                    dropdownOpen
                      ? "border-amber-500/60 ring-2 ring-amber-500/15"
                      : "border-slate-700/80 hover:border-slate-600 focus-visible:border-amber-500/60 focus-visible:ring-2 focus-visible:ring-amber-500/15"
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {selectedFolderOption ? (
                      <>
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span
                          className="truncate font-medium"
                          title={selectedFolderOption.pathLabel}
                        >
                          {selectedFolderOption.pathLabel}
                        </span>
                      </>
                    ) : (
                      <>
                        <FolderRoot className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span className="truncate font-medium">根目录</span>
                        <span className="shrink-0 rounded bg-slate-800/70 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                          顶层
                        </span>
                      </>
                    )}
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-150 ${
                      dropdownOpen ? "rotate-180 text-amber-400" : ""
                    }`}
                  />
                </button>
              </div>
            )}

            {/* Footer */}
            <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
              <span className="text-[10.5px] text-slate-500">
                回车创建 · Esc 取消
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!trimmedName || isDuplicate}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 px-3.5 py-1.5 text-xs font-medium text-amber-100 ring-1 ring-amber-500/45 transition hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  <span>创建目录</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
      {dropdownMenu}
    </>
  );

  return typeof document !== "undefined"
    ? createPortal(modal, document.body)
    : modal;
}

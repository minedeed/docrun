import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Binary,
  BookPlus,
  Calendar,
  Check,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  FileCode2,
  FilePlus2,
  GitCompare,
  HardDrive,
  History,
  Info,
  LayoutTemplate,
  Menu,
  Minus,
  Moon,
  Network,
  Palette,
  PanelLeft,
  Replace,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Sun,
  Table2,
  Wand2,
  Wifi,
  X,
} from "lucide-react";
import type { EditorMode } from "./MarkdownEditor";
import { useT } from "../lib/i18n";
import { isMobilePlatform, isTauriRuntime, type AppStatus } from "../lib/ipc";
import {
  APP_THEMES,
  isNoMotionMode,
  THEME_BY_ID,
  type AppTheme,
} from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";

type MenuId = "file" | "edit" | "view" | "tools" | "help";

interface MenuSubGroup {
  title?: string;
  items: MenuItem[];
}

interface MenuItem {
  label: string;
  shortcut?: string;
  checked?: boolean;
  danger?: boolean;
  dividerAfter?: boolean;
  swatchBg?: string;
  swatchAccent?: string;
  submenuGroups?: MenuSubGroup[];
  onClick?: () => void;
}

export type WorkspaceViewMode = "editor" | "split" | "reader";

interface TitleBarProps {
  status: AppStatus | null;
  activeNotePath: string | null;
  saveState: "saved" | "dirty" | "saving";
  editorMode: EditorMode;
  showSidebar: boolean;
  showReader: boolean;
  workspaceView: WorkspaceViewMode;
  splitMode: boolean;
  focusMode: boolean;
  appTheme: AppTheme;
  onNewNote: () => void;
  onOpenDailyNote: () => void;
  onOpenTemplates: () => void;
  onImportEbook: () => void;
  onOpenVault: () => void;
  onRefreshVault: () => void;
  onSave: () => void;
  onToggleSidebar: () => void;
  onToggleReader: () => void;
  onChangeWorkspaceView: (view: WorkspaceViewMode) => void;
  onToggleSplit: () => void;
  onToggleFocusMode: () => void;
  onChangeEditorMode: (mode: EditorMode) => void;
  onChangeTheme: (theme: AppTheme) => void;
  onOpenCommandPalette: () => void;
  onOpenGlobalReplace: () => void;
  onOpenHistoryTrash: (tab?: "history" | "trash") => void;
  onOpenSettings: () => void;
  onOpenTextWorkbench: () => void;
  onOpenEncodeDecode: () => void;
  onOpenCsvEditor: () => void;
  onOpenLargeFile: () => void;
  onOpenDiffCompare: () => void;
  onOpenMacros: () => void;
  onOpenGraph: () => void;
  onOpenCompanion: () => void;
  onExportHtml: () => void;
  onExportMarkdown: () => void;
  onExportPdf: () => void;
  onOpenShortcuts: () => void;
  onOpenAbout: () => void;
}

export default function TitleBar({
  status,
  activeNotePath,
  saveState,
  editorMode,
  showSidebar,
  showReader,
  workspaceView,
  splitMode,
  focusMode,
  appTheme,
  onNewNote,
  onOpenDailyNote,
  onOpenTemplates,
  onImportEbook,
  onOpenVault,
  onRefreshVault,
  onSave,
  onToggleSidebar,
  onToggleReader,
  onChangeWorkspaceView,
  onToggleSplit,
  onToggleFocusMode,
  onChangeEditorMode,
  onChangeTheme,
  onOpenCommandPalette,
  onOpenGlobalReplace,
  onOpenHistoryTrash,
  onOpenSettings,
  onOpenTextWorkbench,
  onOpenEncodeDecode,
  onOpenCsvEditor,
  onOpenLargeFile,
  onOpenDiffCompare,
  onOpenMacros,
  onOpenGraph,
  onOpenCompanion,
  onExportHtml,
  onExportMarkdown,
  onExportPdf,
  onOpenShortcuts,
  onOpenAbout,
}: TitleBarProps) {
  const { t } = useT();
  const keybindings = useDocRunStore((s) => s.settings.keybindings);
  const isDesktopTauri =
    isTauriRuntime() && !isMobilePlatform(status?.sandbox?.platform);
  const [maximized, setMaximized] = useState(false);
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [themePickerOpen, setThemePickerOpen] = useState(false);
  const menuBarRef = useRef<HTMLDivElement | null>(null);
  const themePickerRef = useRef<HTMLDivElement | null>(null);
  const activeThemeMeta = THEME_BY_ID[appTheme];
  const lightThemes = APP_THEMES.filter((t) => t.group === "light");
  const darkThemes = APP_THEMES.filter((t) => t.group === "dark");

  useEffect(() => {
    if (!isDesktopTauri) return;
    const win = getCurrentWindow();
    let unlisten: (() => void) | undefined;

    void win.isMaximized().then(setMaximized).catch(() => {});
    void win
      .onResized(() => {
        void win.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      unlisten?.();
    };
  }, [isDesktopTauri]);

  // Close menus on outside click or Escape
  useEffect(() => {
    if (!openMenu && !mobileMenuOpen && !themePickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuBarRef.current && !menuBarRef.current.contains(target)) {
        setOpenMenu(null);
        setOpenSubmenu(null);
      }
      if (
        themePickerRef.current &&
        !themePickerRef.current.contains(target)
      ) {
        setThemePickerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setOpenSubmenu(null);
        setMobileMenuOpen(false);
        setThemePickerOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu, mobileMenuOpen, themePickerOpen]);

  // Mobile left-edge swipe right to open drawer
  useEffect(() => {
    if (typeof window === "undefined") return;
    let startX: number | null = null;
    let startY: number | null = null;

    const onTouchStart = (e: TouchEvent) => {
      if (window.innerWidth >= 768 || mobileMenuOpen || e.touches.length !== 1) {
        startX = null;
        return;
      }
      const t = e.touches[0];
      // Allow starting near the left side (0..64px) without fighting system back gesture
      if (t.clientX <= 64) {
        startX = t.clientX;
        startY = t.clientY;
      } else {
        startX = null;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (startX === null || startY === null || e.changedTouches.length !== 1) {
        startX = null;
        return;
      }
      const t = e.changedTouches[0];
      const dx = t.clientX - startX;
      const dy = Math.abs(t.clientY - startY);
      startX = null;
      startY = null;
      if (dx >= 52 && dy <= 48) {
        setMobileMenuOpen(true);
      }
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchend", onTouchEnd);
    };
  }, [mobileMenuOpen]);

  const drawerTouchRef = useRef<{ x: number; y: number } | null>(null);

  const handleDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDesktopTauri || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input, select, a, [data-menu-root]")) {
      return;
    }
    setOpenMenu(null);
    setMobileMenuOpen(false);
    if (e.detail === 2) {
      void getCurrentWindow().toggleMaximize();
    } else {
      void getCurrentWindow().startDragging();
    }
  };

  const menus: { id: MenuId; label: string; items: MenuItem[] }[] = [
    {
      id: "file",
      label: t("menu.file"),
      items: [
        {
          label: t("menu.newNote"),
          shortcut: keybindings.newNote,
          onClick: onNewNote,
        },
        { label: t("menu.dailyNote"), onClick: onOpenDailyNote },
        {
          label: t("menu.templates"),
          shortcut: keybindings.openTemplates,
          onClick: onOpenTemplates,
        },
        {
          label: "导入电子书（EPUB / AZW3）...",
          onClick: onImportEbook,
        },
        {
          label: t("menu.openVault"),
          shortcut: "Ctrl+O",
          onClick: onOpenVault,
          dividerAfter: true,
        },
        {
          label: t("menu.save"),
          shortcut: keybindings.save,
          onClick: onSave,
        },
        {
          label: t("menu.refreshVault"),
          onClick: onRefreshVault,
          dividerAfter: true,
        },
        { label: t("menu.exportHtml"), onClick: onExportHtml },
        { label: t("menu.exportMd"), onClick: onExportMarkdown },
        {
          label: t("menu.exportPdf"),
          onClick: onExportPdf,
          dividerAfter: true,
        },
        {
          label: t("menu.settings"),
          shortcut: keybindings.openSettings,
          onClick: onOpenSettings,
          dividerAfter: isDesktopTauri,
        },
        ...(isDesktopTauri
          ? [
              {
                label: "退出 DocRun",
                danger: true,
                onClick: () => void getCurrentWindow().close(),
              },
            ]
          : []),
      ],
    },
    {
      id: "edit",
      label: t("menu.edit"),
      items: [
        {
          label: "撤销",
          shortcut: "Ctrl+Z",
          onClick: () => document.execCommand("undo"),
        },
        {
          label: "重做",
          shortcut: "Ctrl+Shift+Z",
          onClick: () => document.execCommand("redo"),
          dividerAfter: true,
        },
        {
          label: t("menu.commandPalette"),
          shortcut: keybindings.commandPalette,
          onClick: onOpenCommandPalette,
        },
        {
          label: t("menu.globalReplace"),
          shortcut: keybindings.globalReplace,
          onClick: onOpenGlobalReplace,
        },
        {
          label: t("menu.historyTrash"),
          shortcut: keybindings.openHistory,
          onClick: () => onOpenHistoryTrash("history"),
          dividerAfter: true,
        },
        {
          label: "所见即所得模式",
          checked: editorMode === "wysiwyg",
          onClick: () => onChangeEditorMode("wysiwyg"),
        },
        {
          label: "纯 Markdown 源码模式",
          shortcut: keybindings.toggleMode,
          checked: editorMode === "source",
          onClick: () => onChangeEditorMode("source"),
        },
      ],
    },
    {
      id: "view",
      label: t("menu.view"),
      items: [
        {
          label: t("menu.toggleSidebar"),
          shortcut: keybindings.toggleSidebar,
          checked: showSidebar,
          onClick: onToggleSidebar,
        },
        {
          label: t("menu.toggleReader"),
          shortcut: keybindings.toggleReader,
          checked: showReader,
          onClick: onToggleReader,
        },
        {
          label: t("menu.toggleSplit"),
          shortcut: keybindings.toggleSplit,
          checked: splitMode,
          onClick: onToggleSplit,
          dividerAfter: true,
        },
        {
          label: t("menu.focusMode"),
          checked: focusMode,
          onClick: onToggleFocusMode,
        },
        {
          label: t("menu.graph"),
          onClick: onOpenGraph,
          dividerAfter: true,
        },
        {
          label: t("menu.theme"),
          shortcut: activeThemeMeta.shortName,
          swatchBg: activeThemeMeta.swatchBg,
          swatchAccent: activeThemeMeta.swatchAccent,
          dividerAfter: isDesktopTauri,
          submenuGroups: [
            {
              title: "浅色 / 护眼",
              items: lightThemes.map((t) => ({
                label: t.name,
                checked: appTheme === t.id,
                swatchBg: t.swatchBg,
                swatchAccent: t.swatchAccent,
                onClick: () => onChangeTheme(t.id),
              })),
            },
            {
              title: "深色 / 夜间",
              items: darkThemes.map((t) => ({
                label: t.name,
                checked: appTheme === t.id,
                swatchBg: t.swatchBg,
                swatchAccent: t.swatchAccent,
                onClick: () => onChangeTheme(t.id),
              })),
            },
          ],
        },
        ...(isDesktopTauri
          ? [
              {
                label: maximized ? t("menu.restore") : t("menu.maximize"),
                onClick: () => void getCurrentWindow().toggleMaximize(),
              },
            ]
          : []),
      ],
    },
    {
      id: "tools",
      label: t("menu.tools"),
      items: [
        {
          label: t("menu.textWorkbench"),
          shortcut: "Ctrl+Shift+E",
          onClick: onOpenTextWorkbench,
        },
        {
          label: t("menu.encodeDecode"),
          shortcut: "Ctrl+Shift+B",
          onClick: onOpenEncodeDecode,
        },
        {
          label: t("menu.csvEditor"),
          shortcut: "Ctrl+Shift+G",
          onClick: onOpenCsvEditor,
        },
        {
          label: t("menu.largeFile"),
          shortcut: "Ctrl+Shift+L",
          onClick: onOpenLargeFile,
          dividerAfter: true,
        },
        {
          label: t("menu.diffCompare"),
          shortcut: "Ctrl+Shift+D",
          onClick: onOpenDiffCompare,
        },
        {
          label: t("menu.macros"),
          shortcut: "Ctrl+Shift+M",
          onClick: onOpenMacros,
        },
      ],
    },
    {
      id: "help",
      label: t("menu.help"),
      items: [
        { label: t("menu.companion"), onClick: onOpenCompanion, dividerAfter: true },
        { label: t("menu.shortcuts"), onClick: onOpenShortcuts },
        { label: t("menu.about"), onClick: onOpenAbout },
      ],
    },
  ];

  const triggerItem = (item: MenuItem) => {
    if (!item.onClick) return;
    setOpenMenu(null);
    setOpenSubmenu(null);
    setMobileMenuOpen(false);
    item.onClick();
  };

  return (
    <header
      data-tauri-drag-region
      onMouseDown={handleDragMouseDown}
      className="docrun-no-print relative z-40 flex h-10 shrink-0 select-none items-center justify-between border-b border-slate-800/80 bg-slate-900 pl-2 pr-1"
    >
      {/* Left: App Icon + Top-Left Menu Bar + Active File */}
      <div
        ref={menuBarRef}
        data-menu-root
        className="flex min-w-0 shrink items-center gap-0.5 overflow-visible"
      >
        <div
          className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-sky-500/15 text-sky-400"
          title="DocRun (docrun.ink)"
        >
          <Sparkles className="h-3.5 w-3.5" />
        </div>

        {/* Desktop Menu Bar (文件 / 编辑 / 视图 / 帮助) */}
        <div className="hidden shrink-0 items-center gap-0.5 md:flex">
          {menus.map((menu) => (
            <div key={menu.id} className="relative shrink-0">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setOpenSubmenu(null);
                  setOpenMenu((prev) => (prev === menu.id ? null : menu.id));
                }}
                onMouseEnter={() => {
                  if (openMenu !== null && openMenu !== menu.id) {
                    setOpenSubmenu(null);
                    setOpenMenu(menu.id);
                  }
                }}
                className={`whitespace-nowrap rounded-md px-2 py-1 text-xs transition ${
                  openMenu === menu.id
                    ? "bg-slate-800 text-slate-100"
                    : "text-slate-300 hover:bg-slate-800/70 hover:text-slate-100"
                }`}
              >
                {menu.label}
              </button>

              {openMenu === menu.id && (
                <div className="docrun-popover docrun-menu-pop absolute left-0 top-full z-50 mt-1 min-w-60 w-max rounded-lg border border-slate-700/80 p-1 backdrop-blur">
                  {menu.items.map((item) => {
                    const hasSubmenu = Boolean(item.submenuGroups?.length);
                    const subOpen = hasSubmenu && openSubmenu === item.label;
                    return (
                      <div
                        key={item.label}
                        className="relative"
                        onMouseEnter={() =>
                          setOpenSubmenu(hasSubmenu ? item.label : null)
                        }
                      >
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            if (hasSubmenu) {
                              setOpenSubmenu((prev) =>
                                prev === item.label ? null : item.label
                              );
                            } else {
                              triggerItem(item);
                            }
                          }}
                          className={`flex w-full items-center justify-between gap-4 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-xs transition ${
                            item.danger
                              ? "text-rose-300 hover:bg-rose-500/20"
                              : subOpen
                                ? "bg-sky-500/20 text-sky-100"
                                : "text-slate-200 hover:bg-sky-500/20 hover:text-sky-100"
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            <span className="inline-flex w-3.5 justify-center">
                              {item.checked && (
                                <Check className="h-3 w-3 text-sky-400" />
                              )}
                            </span>
                            {item.swatchBg && (
                              <span
                                className="relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-slate-500/60"
                                style={{ backgroundColor: item.swatchBg }}
                              >
                                {item.swatchAccent && (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ backgroundColor: item.swatchAccent }}
                                  />
                                )}
                              </span>
                            )}
                            <span>{item.label}</span>
                          </span>
                          <span className="flex items-center gap-1">
                            {item.shortcut && (
                              <span className="font-mono text-[10px] text-slate-500">
                                {item.shortcut}
                              </span>
                            )}
                            {hasSubmenu && (
                              <ChevronRight className="h-3 w-3 text-slate-500" />
                            )}
                          </span>
                        </button>

                        {subOpen && item.submenuGroups && (
                          <div className="absolute left-full top-0 z-50 pl-1.5">
                            <div className="docrun-popover min-w-56 w-max rounded-lg border border-slate-700/80 p-1.5 backdrop-blur">
                              {item.submenuGroups.map((group, gIdx) => (
                                <div
                                  key={group.title ?? gIdx}
                                  className={
                                    gIdx > 0
                                      ? "mt-1.5 border-t border-slate-800 pt-1.5"
                                      : ""
                                  }
                                >
                                  {group.title && (
                                    <div className="px-2 py-1 text-[10px] font-medium text-slate-500">
                                      {group.title}
                                    </div>
                                  )}
                                  {group.items.map((subItem) => (
                                    <button
                                      key={subItem.label}
                                      type="button"
                                      onClick={() => triggerItem(subItem)}
                                      className="flex w-full items-center justify-between gap-3 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-sky-500/20 hover:text-sky-100"
                                    >
                                      <span className="flex items-center gap-2">
                                        <span className="inline-flex w-3.5 justify-center">
                                          {subItem.checked && (
                                            <Check className="h-3 w-3 text-sky-400" />
                                          )}
                                        </span>
                                        {subItem.swatchBg && (
                                          <span
                                            className="relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-slate-500/60"
                                            style={{
                                              backgroundColor: subItem.swatchBg,
                                            }}
                                          >
                                            {subItem.swatchAccent && (
                                              <span
                                                className="h-1.5 w-1.5 rounded-full"
                                                style={{
                                                  backgroundColor:
                                                    subItem.swatchAccent,
                                                }}
                                              />
                                            )}
                                          </span>
                                        )}
                                        <span>{subItem.label}</span>
                                      </span>
                                    </button>
                                  ))}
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
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Compact Hamburger Trigger on Narrow Screens (< md) */}
        <div className="relative md:hidden">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800"
            title="菜单"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>

        {/* Left Slide-Out Navigation Drawer (Mobile < md) */}
        {typeof document !== "undefined" &&
          (!isNoMotionMode() || mobileMenuOpen) &&
          createPortal(
            <div
              className={`fixed inset-0 z-50 md:hidden ${
                mobileMenuOpen ? "pointer-events-auto" : "pointer-events-none"
              }`}
              aria-hidden={!mobileMenuOpen}
            >
              {/* Dimmed Backdrop */}
              <div
                onClick={() => setMobileMenuOpen(false)}
                className={`docrun-drawer-backdrop absolute inset-0 bg-black/50 backdrop-blur-[2px] ${
                  mobileMenuOpen ? "opacity-100" : "opacity-0"
                }`}
              />

              {/* Sliding Left Panel */}
              <aside
                onTouchStart={(e) => {
                  if (e.touches.length === 1) {
                    drawerTouchRef.current = {
                      x: e.touches[0].clientX,
                      y: e.touches[0].clientY,
                    };
                  }
                }}
                onTouchEnd={(e) => {
                  const start = drawerTouchRef.current;
                  drawerTouchRef.current = null;
                  if (!start || e.changedTouches.length !== 1) return;
                  const t = e.changedTouches[0];
                  const dx = t.clientX - start.x;
                  const dy = Math.abs(t.clientY - start.y);
                  if (dx <= -45 && dy <= 60) {
                    setMobileMenuOpen(false);
                  }
                }}
                className={`docrun-popover docrun-drawer-panel absolute inset-y-0 left-0 flex w-[78vw] max-w-[300px] flex-col border-r border-slate-700/80 shadow-2xl ${
                  mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
                }`}
              >
                {/* Drawer Header */}
                <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-sky-400" />
                    <span className="text-sm font-semibold text-slate-100">
                      DocRun
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(false)}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                    title="关闭菜单"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Scrollable Drawer Content */}
                <div className="flex-1 overflow-y-auto px-2.5 py-3">
                  {/* Quick Theme Strip */}
                  <div className="mb-3 rounded-xl border border-slate-800/90 bg-slate-950/50 p-2.5">
                    <div className="mb-2 flex items-center justify-between px-0.5 text-[11px] font-medium text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <Palette className="h-3.5 w-3.5 text-sky-400" />
                        <span>全局配色主题</span>
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {activeThemeMeta.shortName}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {APP_THEMES.map((themeOpt) => {
                        const active = appTheme === themeOpt.id;
                        return (
                          <button
                            key={themeOpt.id}
                            type="button"
                            onClick={() => onChangeTheme(themeOpt.id)}
                            className={`flex flex-col items-center gap-1 rounded-lg border px-1 py-1.5 text-[10px] transition ${
                              active
                                ? "border-sky-500/60 bg-sky-500/15 text-sky-300"
                                : "border-slate-800/80 bg-slate-900/50 text-slate-400 hover:border-slate-700"
                            }`}
                          >
                            <span
                              className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-slate-500/60"
                              style={{ backgroundColor: themeOpt.swatchBg }}
                            >
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: themeOpt.swatchAccent }}
                              />
                            </span>
                            <span className="truncate">{themeOpt.shortName}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Section 1: Common */}
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
                    常用功能
                  </div>
                  {[
                    {
                      label: t("menu.settings"),
                      icon: <Settings className="h-4 w-4 text-sky-400" />,
                      action: onOpenSettings,
                    },
                    {
                      label: t("menu.companion"),
                      icon: <Wifi className="h-4 w-4 text-emerald-400" />,
                      action: onOpenCompanion,
                    },
                    {
                      label: "导入电子书（EPUB / AZW3）",
                      icon: <BookPlus className="h-4 w-4 text-emerald-400" />,
                      action: onImportEbook,
                    },
                    {
                      label: t("menu.commandPalette"),
                      icon: <Search className="h-4 w-4 text-slate-400" />,
                      action: onOpenCommandPalette,
                    },
                    {
                      label: t("menu.newNote"),
                      icon: <FilePlus2 className="h-4 w-4 text-slate-400" />,
                      action: onNewNote,
                    },
                    {
                      label: t("menu.dailyNote"),
                      icon: <Calendar className="h-4 w-4 text-slate-400" />,
                      action: onOpenDailyNote,
                    },
                    {
                      label: t("menu.templates"),
                      icon: <LayoutTemplate className="h-4 w-4 text-slate-400" />,
                      action: onOpenTemplates,
                    },
                    {
                      label: t("menu.graph"),
                      icon: <Network className="h-4 w-4 text-slate-400" />,
                      action: onOpenGraph,
                    },
                    {
                      label: t("menu.historyTrash"),
                      icon: <History className="h-4 w-4 text-slate-400" />,
                      action: () => onOpenHistoryTrash("history"),
                    },
                    {
                      label: t("menu.globalReplace"),
                      icon: <Replace className="h-4 w-4 text-slate-400" />,
                      action: onOpenGlobalReplace,
                    },
                  ].map((entry) => (
                    <button
                      key={entry.label}
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        entry.action();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-xs text-slate-200 transition active:bg-sky-500/20"
                    >
                      {entry.icon}
                      <span>{entry.label}</span>
                    </button>
                  ))}

                  <div className="my-2 border-t border-slate-800" />

                  {/* Section 2: Power Tools */}
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
                    高效工具
                  </div>
                  {[
                    {
                      label: t("menu.textWorkbench"),
                      icon: <Wand2 className="h-4 w-4 text-slate-400" />,
                      action: onOpenTextWorkbench,
                    },
                    {
                      label: t("menu.encodeDecode"),
                      icon: <Binary className="h-4 w-4 text-slate-400" />,
                      action: onOpenEncodeDecode,
                    },
                    {
                      label: t("menu.csvEditor"),
                      icon: <Table2 className="h-4 w-4 text-slate-400" />,
                      action: onOpenCsvEditor,
                    },
                    {
                      label: t("menu.largeFile"),
                      icon: <HardDrive className="h-4 w-4 text-slate-400" />,
                      action: onOpenLargeFile,
                    },
                    {
                      label: t("menu.diffCompare"),
                      icon: <GitCompare className="h-4 w-4 text-slate-400" />,
                      action: onOpenDiffCompare,
                    },
                    {
                      label: t("menu.macros"),
                      icon: <FileCode2 className="h-4 w-4 text-slate-400" />,
                      action: onOpenMacros,
                    },
                  ].map((entry) => (
                    <button
                      key={entry.label}
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        entry.action();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-xs text-slate-200 transition active:bg-sky-500/20"
                    >
                      {entry.icon}
                      <span>{entry.label}</span>
                    </button>
                  ))}

                  <div className="my-2 border-t border-slate-800" />

                  {/* Section 3: Export & About */}
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
                    导出与关于
                  </div>
                  {[
                    {
                      label: t("menu.exportMd"),
                      icon: <Download className="h-4 w-4 text-slate-400" />,
                      action: onExportMarkdown,
                    },
                    {
                      label: t("menu.exportHtml"),
                      icon: <Download className="h-4 w-4 text-slate-400" />,
                      action: onExportHtml,
                    },
                    {
                      label: t("menu.about"),
                      icon: <Info className="h-4 w-4 text-slate-400" />,
                      action: onOpenAbout,
                    },
                  ].map((entry) => (
                    <button
                      key={entry.label}
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        entry.action();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-xs text-slate-200 transition active:bg-sky-500/20"
                    >
                      {entry.icon}
                      <span>{entry.label}</span>
                    </button>
                  ))}
                </div>
              </aside>
            </div>,
            document.body
          )}

        <span className="mx-1.5 hidden h-4 w-px shrink-0 bg-slate-800 sm:inline-block" />

        <button
          type="button"
          onClick={onToggleSidebar}
          className={`hidden shrink-0 rounded-md p-1.5 transition lg:inline-flex ${
            showSidebar
              ? "text-slate-300 hover:bg-slate-800"
              : "text-slate-500 hover:bg-slate-800 hover:text-slate-200"
          }`}
          title="显示/隐藏侧边栏 (Ctrl+B)"
        >
          <PanelLeft className="h-3.5 w-3.5" />
        </button>

        {activeNotePath && (
          <div className="flex min-w-0 items-center gap-1.5 pl-1 pr-2">
            <span className="min-w-0 truncate font-mono text-xs text-slate-300">
              {activeNotePath}
            </span>
            <button
              type="button"
              onClick={onSave}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-slate-400 transition hover:bg-slate-800"
              title="Ctrl+S 手动保存"
            >
              {saveState === "saved" ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : saveState === "saving" ? (
                <span>保存中...</span>
              ) : (
                <>
                  <Save className="h-3 w-3 text-amber-300" />
                  <span className="text-amber-300">未保存</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Center Drag Region */}
      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />

      {/* Right: Search + Sandbox Badge + Mode Toggle + Reader Toggle + Window Controls */}
      <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          className="group hidden h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/70 px-2 text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-slate-100 sm:flex"
          title={`${t("menu.commandPalette")} (${keybindings.commandPalette})`}
        >
          <Search className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-sky-400" />
          <span>{t("bar.search")}</span>
          <kbd className="rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-500">
            {keybindings.commandPalette}
          </kbd>
        </button>

        <button
          type="button"
          onClick={onOpenDailyNote}
          className="group hidden h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/60 px-2 text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-slate-100 xl:flex"
          title={t("menu.dailyNote")}
        >
          <Calendar className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-sky-400" />
          <span>{t("bar.daily")}</span>
        </button>

        <button
          type="button"
          onClick={onOpenGraph}
          className="group hidden h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/60 px-2 text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-slate-100 md:flex"
          title={t("menu.graph")}
        >
          <Network className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-sky-400" />
          <span>{t("bar.graph")}</span>
        </button>

        <div ref={themePickerRef} data-menu-root className="relative hidden shrink-0 md:block">
          <button
            type="button"
            onClick={() => setThemePickerOpen((v) => !v)}
            className={`flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-[11px] transition ${
              themePickerOpen
                ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                : "border-slate-800/90 bg-slate-950/60 text-slate-400 hover:border-sky-500/40 hover:text-slate-100"
            }`}
            title={`切换全局主题（当前：${activeThemeMeta.name}）`}
          >
            {activeThemeMeta.group === "dark" ? (
              <Moon className="h-3 w-3 shrink-0 text-slate-400" />
            ) : (
              <Sun className="h-3 w-3 shrink-0 text-slate-400" />
            )}
            <span
              className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full border border-slate-500/60"
              style={{ backgroundColor: activeThemeMeta.swatchBg }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: activeThemeMeta.swatchAccent }}
              />
            </span>
            <span className="hidden xl:inline">{activeThemeMeta.shortName}</span>
          </button>

          {themePickerOpen && (
            <div className="docrun-popover docrun-menu-pop absolute right-0 top-full z-50 mt-1.5 w-72 rounded-xl border border-slate-700/80 p-2.5 backdrop-blur">
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                  <Palette className="h-3.5 w-3.5 text-sky-400" />
                  全局配色主题
                </span>
                <span className="text-[10px] text-slate-500">
                  {APP_THEMES.length} 款预设
                </span>
              </div>

              {(
                [
                  ["浅色 / 护眼", lightThemes],
                  ["深色 / 夜间", darkThemes],
                ] as const
              ).map(([groupTitle, list], groupIdx) => (
                <div key={groupTitle} className={groupIdx > 0 ? "mt-2.5" : ""}>
                  <div className="mb-1 px-1 text-[10px] font-medium text-slate-500">
                    {groupTitle}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {list.map((t) => {
                      const active = appTheme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            onChangeTheme(t.id);
                            setThemePickerOpen(false);
                          }}
                          className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition ${
                            active
                              ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                              : "border-slate-800/90 bg-slate-950/60 text-slate-200 hover:border-slate-700 hover:bg-slate-800/70"
                          }`}
                          title={t.description}
                        >
                          <span
                            className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-500/60 shadow-inner"
                            style={{ backgroundColor: t.swatchBg }}
                          >
                            <span
                              className="h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: t.swatchAccent }}
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-1 text-[11px] font-medium leading-tight">
                              <span className="truncate">{t.name}</span>
                              {active && (
                                <Check className="h-3 w-3 shrink-0 text-sky-400" />
                              )}
                            </span>
                            <span className="mt-0.5 block truncate text-[9px] text-slate-500">
                              {t.description}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenCompanion}
          className="group hidden h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/60 px-2 text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-slate-100 xl:flex"
          title={t("menu.companion")}
        >
          <Wifi className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-sky-400" />
          <span>{t("bar.companion")}</span>
        </button>

        <button
          type="button"
          onClick={onToggleSplit}
          className={`hidden h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] transition lg:flex ${
            splitMode
              ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
              : "border-slate-800/90 bg-slate-950/60 text-slate-400 hover:border-sky-500/40 hover:text-slate-100"
          }`}
          title={`${t("menu.toggleSplit")} (${keybindings.toggleSplit})`}
        >
          <Columns2 className="h-3 w-3 shrink-0" />
          <span>{t("bar.split")}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="group flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/60 px-2 text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-slate-100"
          title={`${t("menu.settings")} (${keybindings.openSettings})`}
        >
          <Settings className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-sky-400" />
          <span className="hidden 2xl:inline">{t("bar.settings")}</span>
        </button>

        {status && (
          <button
            type="button"
            onClick={onOpenAbout}
            className="hidden h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/60 px-2 text-[11px] text-slate-400 transition hover:border-slate-700 hover:text-slate-200 xl:flex"
            title={status.sandbox.note ?? undefined}
          >
            <ShieldCheck
              className={`h-3 w-3 shrink-0 ${
                status.sandbox.available ? "text-emerald-400" : "text-amber-400"
              }`}
            />
            <span>{status.sandbox.backend}</span>
          </button>
        )}

        <div className="flex h-6 shrink-0 items-center rounded-md border border-slate-800 bg-slate-950/70 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => onChangeEditorMode("wysiwyg")}
            className={`whitespace-nowrap rounded px-2 py-0.5 leading-none transition ${
              editorMode === "wysiwyg"
                ? "bg-sky-500/20 text-sky-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {t("bar.wysiwyg")}
          </button>
          <button
            type="button"
            onClick={() => onChangeEditorMode("source")}
            className={`whitespace-nowrap rounded px-2 py-0.5 leading-none transition ${
              editorMode === "source"
                ? "bg-sky-500/20 text-sky-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {t("bar.source")}
          </button>
        </div>

        {/* 3-way Desktop Workspace View Switcher: Editor Only | Split (Resizable) | Reader Only */}
        <div
          className="hidden h-6 shrink-0 items-center rounded-md border border-slate-800 bg-slate-950/70 p-0.5 text-[11px] lg:flex"
          title={`切换工作区视图（分屏模式可拖动中间分割线调节宽度，快捷键 ${keybindings.toggleReader}）`}
        >
          {(
            [
              ["editor", "仅笔记"],
              ["split", "分屏"],
              ["reader", "仅阅读"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onChangeWorkspaceView(id)}
              className={`whitespace-nowrap rounded px-2 py-0.5 leading-none transition ${
                workspaceView === id
                  ? "bg-sky-500/20 text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Custom Desktop Window Controls */}
        {isDesktopTauri && (
          <div className="ml-1 flex shrink-0 items-center border-l border-slate-800/80 pl-1">
            <button
              type="button"
              onClick={() => void getCurrentWindow().minimize()}
              className="flex h-7 w-8 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              title="最小化"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void getCurrentWindow().toggleMaximize()}
              className="flex h-7 w-8 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              title={maximized ? "还原" : "最大化"}
            >
              {maximized ? (
                <Copy className="h-3 w-3" />
              ) : (
                <Square className="h-3 w-3" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void getCurrentWindow().close()}
              className="flex h-7 w-8 items-center justify-center rounded-md text-slate-400 transition hover:bg-rose-500/80 hover:text-white"
              title="关闭"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

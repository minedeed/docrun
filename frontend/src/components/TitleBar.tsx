import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  BookPlus,
  Calendar,
  Check,
  ChevronRight,
  Cloud,
  Code,
  Columns2,
  Copy,
  Download,
  Eye,
  FilePlus2,
  FileUp,
  FolderInput,
  Globe,
  Highlighter,
  Info,
  Loader2,
  Menu,
  Minus,
  Network,
  Palette,
  PanelLeft,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings,
  Sparkles,
  Square,
  Terminal,
  Wifi,
  X,
  ZoomIn,
} from "lucide-react";
import type { EditorMode } from "./MarkdownEditor";
import { useT } from "../lib/i18n";
import {
  appQuit,
  isMobilePlatform,
  isTauriRuntime,
  toggleWindowMaximize,
  type AppStatus,
} from "../lib/ipc";
import {
  stepUiZoom,
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  UI_ZOOM_PRESETS,
} from "../lib/settings";
import {
  APP_THEMES,
  THEME_BY_ID,
  type AppTheme,
} from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";
import { BackPriority, useBackHandler } from "../lib/backStack";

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

export type WorkspaceViewMode = "editor" | "reader";

interface TitleBarProps {
  status: AppStatus | null;
  activeNotePath: string | null;
  saveState: "saved" | "dirty" | "saving";
  editorMode: EditorMode;
  showSidebar: boolean;
  showReader: boolean;
  splitMode: boolean;
  focusMode: boolean;
  appTheme: AppTheme;
  mobileHidden?: boolean;
  /** Hide across all viewport widths (used by Mobile & DocRun Ink double-tap fullscreen reading). */
  fullscreenHidden?: boolean;
  /** Tailwind visibility classes for the WYSIWYG/Source toggle (hidden while reading). */
  editorModeToggleClassName?: string;
  onNewNote: () => void;
  onOpenLocalMarkdown: () => void;
  onImportMarkdown: () => void;
  onOpenDailyNote: () => void;
  onOpenTemplates: () => void;
  onImportEbook: () => void;
  onOpenVault: () => void;
  onRefreshVault: () => void;
  onSave: () => void;
  onToggleSidebar: () => void;
  onToggleReader: () => void;
  onToggleSplit: () => void;
  onToggleFocusMode: () => void;
  onChangeEditorMode: (mode: EditorMode) => void;
  onChangeTheme: (theme: AppTheme) => void;
  onOpenCommandPalette: () => void;
  onOpenGlobalReplace: () => void;
  onOpenHistoryTrash: (tab?: "history" | "trash") => void;
  onOpenSettings: () => void;
  cloudSyncConfigured?: boolean;
  cloudSyncBusy?: boolean;
  cloudSyncLabel?: string;
  onCloudSync?: () => void;
  onOpenTextWorkbench: () => void;
  onOpenEncodeDecode: () => void;
  onOpenCsvEditor: () => void;
  onOpenLargeFile: () => void;
  onOpenDiffCompare: () => void;
  onOpenMacros: () => void;
  onOpenGraph: () => void;
  onOpenCompanion: () => void;
  remoteHostPeerCount?: number;
  remoteClientConnected?: boolean;
  onOpenRemoteAiWorkbench?: () => void;
  onOpenHighlightsHub?: () => void;
  onOpenWebReader?: () => void;
  onOpenFlashcards?: () => void;
  onOpenAiAssistant?: () => void;
  aiWorkbenchMode?: boolean;
  onToggleAiWorkbenchMode?: () => void;
  onOpenCalendarStats?: () => void;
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
  splitMode,
  focusMode,
  appTheme,
  mobileHidden = false,
  fullscreenHidden = false,
  editorModeToggleClassName = "flex",
  onNewNote,
  onOpenLocalMarkdown,
  onImportMarkdown,
  onOpenDailyNote,
  onOpenTemplates,
  onImportEbook,
  onOpenVault,
  onRefreshVault,
  onSave,
  onToggleSidebar,
  onToggleReader,
  onToggleSplit,
  onToggleFocusMode,
  onChangeEditorMode,
  onChangeTheme,
  onOpenCommandPalette,
  onOpenGlobalReplace,
  onOpenHistoryTrash,
  onOpenSettings,
  cloudSyncConfigured = false,
  cloudSyncBusy = false,
  cloudSyncLabel,
  onCloudSync,
  onOpenTextWorkbench,
  onOpenEncodeDecode,
  onOpenCsvEditor,
  onOpenLargeFile,
  onOpenDiffCompare,
  onOpenMacros,
  onOpenGraph,
  onOpenCompanion,
  remoteHostPeerCount = 0,
  remoteClientConnected = false,
  onOpenRemoteAiWorkbench,
  onOpenHighlightsHub,
  onOpenWebReader,
  onOpenFlashcards,
  onOpenAiAssistant,
  aiWorkbenchMode = false,
  onToggleAiWorkbenchMode,
  onOpenCalendarStats,
  onExportHtml,
  onExportMarkdown,
  onExportPdf,
  onOpenShortcuts,
  onOpenAbout,
}: TitleBarProps) {
  const { t, lang } = useT();
  const isEn = lang === "en";
  const keybindings = useDocRunStore((s) => s.settings.keybindings);
  const uiZoom = useDocRunStore((s) => s.settings.uiZoom);
  const updateSettings = useDocRunStore((s) => s.updateSettings);
  const isDesktopTauri =
    isTauriRuntime() && !isMobilePlatform(status?.sandbox?.platform);
  const isMacDesktop =
    isDesktopTauri && status?.sandbox?.platform === "macos";
  const headerRef = useRef<HTMLElement | null>(null);

  const handleToggleMaximize = () => {
    void toggleWindowMaximize()
      .then((next) => {
        setMaximized(next);
        window.requestAnimationFrame(() => {
          window.dispatchEvent(new Event("resize"));
        });
      })
      .catch(() => {
        void getCurrentWindow().toggleMaximize();
      });
  };
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Account for mobile/tablet CSS root zoom so high zoom (up to 200%) collapses the
  // top bar cleanly instead of overflowing desktop menus across narrow/zoomed screens.
  const cssZoomFactor = isDesktopTauri ? 1 : Math.max(0.75, uiZoom / 100);
  const effectiveBarWidth = viewportWidth / cssZoomFactor;
  const compactBar = !isDesktopTauri || effectiveBarWidth < 980;
  const ultraCompactBar = effectiveBarWidth < 520;
  const noMotion = appTheme === "eink";
  const [maximized, setMaximized] = useState(false);
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuBarRef = useRef<HTMLDivElement | null>(null);
  const activeThemeMeta = THEME_BY_ID[appTheme];
  const lightThemes = APP_THEMES.filter((t) => t.group === "light");
  const darkThemes = APP_THEMES.filter((t) => t.group === "dark");

  const setZoomPct = (next: number) => {
    updateSettings({ uiZoom: stepUiZoom(next, 0) });
  };
  const adjustZoom = (delta: number) => {
    updateSettings({ uiZoom: stepUiZoom(uiZoom, delta) });
  };

  // Android back gesture closes the drawer / open menus before anything else.
  useBackHandler(
    mobileMenuOpen || openMenu !== null,
    () => {
      setMobileMenuOpen(false);
      setOpenMenu(null);
      setOpenSubmenu(null);
    },
    BackPriority.Overlay
  );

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

  // On macOS, intercept double-click on the frameless TitleBar in capture phase before
  // Tauri's built-in drag.js invokes tao's `internal_toggle_maximize` (which triggers
  // AppKit's `setFrame:display:NO animate:YES` black-border bug on borderless windows).
  useEffect(() => {
    if (!isMacDesktop) return;
    let downX = 0;
    let downY = 0;
    const isInteractiveInHeader = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return true;
      return Boolean(
        target.closest(
          'button, a, input, select, textarea, label, summary, [role="button"], [data-tauri-drag-region="false"]'
        )
      );
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0 && e.detail === 2) {
        downX = e.clientX;
        downY = e.clientY;
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 0 || e.detail !== 2) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 4) return;
      const header = headerRef.current;
      if (!header || !(e.target instanceof Node) || !header.contains(e.target)) {
        return;
      }
      if (isInteractiveInHeader(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      handleToggleMaximize();
    };
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mouseup", onMouseUp, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("mouseup", onMouseUp, true);
    };
  }, [isMacDesktop]);

  // Close menus on outside click/tap or Escape
  useEffect(() => {
    if (!openMenu && !mobileMenuOpen) {
      return;
    }
    const onPointerDown = (e: Event) => {
      const target = e.target as Node;
      if (menuBarRef.current && !menuBarRef.current.contains(target)) {
        setOpenMenu(null);
        setOpenSubmenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setOpenSubmenu(null);
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu, mobileMenuOpen]);

  // Mobile left-edge swipe right to open drawer
  useEffect(() => {
    if (typeof window === "undefined") return;
    let startX: number | null = null;
    let startY: number | null = null;

    const onTouchStart = (e: TouchEvent) => {
      if (!compactBar || mobileMenuOpen || e.touches.length !== 1) {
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
  }, [compactBar, mobileMenuOpen]);

  const drawerTouchRef = useRef<{ x: number; y: number } | null>(null);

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
          label: "打开本地 Markdown 文档...",
          shortcut: "Ctrl+O",
          onClick: onOpenLocalMarkdown,
        },
        {
          label: "导入 Markdown 文档到笔记库...",
          shortcut: "Ctrl+Shift+I",
          onClick: onImportMarkdown,
        },
        {
          label: "导入电子书（EPUB / AZW3）...",
          onClick: onImportEbook,
        },
        {
          label: t("menu.openVault"),
          shortcut: "Ctrl+Shift+O",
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
                label: "彻底退出 DocRun",
                danger: true,
                onClick: () => void appQuit(),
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
        },
        ...(onOpenCalendarStats
          ? [
              {
                label: "日记月历与写作统计热力图",
                onClick: onOpenCalendarStats,
              },
            ]
          : []),
        ...(onOpenWebReader
          ? [
              {
                label: "网页链接净化阅读…",
                onClick: onOpenWebReader,
              },
            ]
          : []),
        ...(onOpenHighlightsHub
          ? [
              {
                label: "全局高亮与批注汇总中心",
                onClick: onOpenHighlightsHub,
              },
            ]
          : []),
        ...(onOpenFlashcards
          ? [
              {
                label: "FSRS 间隔重复闪卡复习",
                onClick: onOpenFlashcards,
                dividerAfter: true,
              },
            ]
          : []),
        {
          label: `${t("menu.zoomIn")} (+10%)`,
          shortcut: "Ctrl+=",
          onClick: () => adjustZoom(10),
        },
        {
          label: `${t("menu.zoomOut")} (-10%)`,
          shortcut: "Ctrl+-",
          onClick: () => adjustZoom(-10),
        },
        {
          label: `${t("menu.zoomReset")} · ${uiZoom}%`,
          shortcut: "Ctrl+0",
          checked: uiZoom === UI_ZOOM_DEFAULT,
          onClick: () => setZoomPct(UI_ZOOM_DEFAULT),
        },
        {
          label: isEn ? "Zoom Presets" : "界面缩放比例",
          shortcut: `${uiZoom}%`,
          dividerAfter: true,
          submenuGroups: [
            {
              title: isEn ? "Interface Zoom" : "选择整体缩放比例",
              items: UI_ZOOM_PRESETS.map((pct) => ({
                label: pct === UI_ZOOM_DEFAULT ? `${pct}%（默认）` : `${pct}%`,
                checked: uiZoom === pct,
                onClick: () => setZoomPct(pct),
              })),
            },
          ],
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
                onClick: () => handleToggleMaximize(),
              },
            ]
          : []),
      ],
    },
    {
      id: "tools",
      label: t("menu.tools"),
      items: [
        ...(onOpenAiAssistant
          ? [
              {
                label: "AI 侧边栏助手（Antigravity / BYOK）",
                onClick: onOpenAiAssistant,
              },
            ]
          : []),
        ...(onOpenWebReader
          ? [
              {
                label: "网页链接净化阅读…",
                onClick: onOpenWebReader,
              },
            ]
          : []),
        ...(onOpenHighlightsHub
          ? [
              {
                label: "全局高亮批注汇总与读书笔记同步",
                onClick: onOpenHighlightsHub,
                dividerAfter: true,
              },
            ]
          : []),
        {
          label: t("menu.companion"),
          onClick: onOpenCompanion,
          dividerAfter: true,
        },
        {
          label: isEn ? "Text & File Toolbox" : "扩展文本工具箱",
          submenuGroups: [
            {
              title: isEn ? "Text & Data" : "文本与数据处理",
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
                },
              ],
            },
            {
              title: isEn ? "Diff & Automation" : "对比与自动化",
              items: [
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
          ],
        },
      ],
    },
    {
      id: "help",
      label: t("menu.help"),
      items: [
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
      ref={headerRef}
      data-tauri-drag-region={isDesktopTauri ? "deep" : undefined}
      className={`docrun-no-print relative z-40 h-10 shrink-0 select-none items-center justify-between border-b border-slate-800/80 bg-slate-900 pl-2 pr-1 ${
        fullscreenHidden
          ? "hidden"
          : mobileHidden
            ? "hidden lg:flex"
            : "flex"
      }`}
    >
      {/* Left: App Icon + Top-Left Menu Bar + Active File + Flexible Drag Region */}
      <div className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-visible">
        {isDesktopTauri && onToggleAiWorkbenchMode ? (
          <button
            type="button"
            data-tauri-drag-region="false"
            onClick={onToggleAiWorkbenchMode}
            className={`mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition ${
              aiWorkbenchMode
                ? "bg-sky-500/25 text-sky-300 ring-1 ring-sky-400/55 hover:bg-sky-500/35"
                : "bg-sky-500/15 text-sky-400 hover:bg-sky-500/25 hover:text-sky-300"
            }`}
            title={
              aiWorkbenchMode
                ? "当前：AI 工作台模式 · 点击一键切回笔记模式 (Ctrl+Shift+A)"
                : "DocRun · 点击一键切换到 AI 工作台模式 (Ctrl+Shift+A)"
            }
          >
            {aiWorkbenchMode ? (
              <Terminal className="h-3.5 w-3.5" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
          </button>
        ) : (
          !compactBar && (
            <div
              className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-sky-500/15 text-sky-400"
              title="DocRun (docrun.ink)"
            >
              <Sparkles className="h-3.5 w-3.5" />
            </div>
          )
        )}

        {/* Desktop Menu Bar (文件 / 编辑 / 视图 / 工具 / 帮助) */}
        {!compactBar && (
        <div
          ref={menuBarRef}
          data-tauri-drag-region="false"
          className="flex shrink-0 items-center gap-0.5"
        >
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
        )}

        {/* Compact Hamburger Trigger (Mobile, Tablet, BOOX & High-Zoom Desktop) */}
        {compactBar && (
        <div data-tauri-drag-region="false" className="relative shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800"
            title="菜单"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>
        )}

        {/* Left Slide-Out Navigation Drawer (Mobile, Tablet, BOOX & High-Zoom Desktop) */}
        {compactBar &&
          typeof document !== "undefined" &&
          (!noMotion || mobileMenuOpen) &&
          createPortal(
            <div
              className={`fixed inset-0 z-50 ${
                mobileMenuOpen ? "pointer-events-auto" : "pointer-events-none"
              }`}
              aria-hidden={!mobileMenuOpen}
            >
              {/* Backdrop (instant transparent hit-target in E-Ink / Ink edition: no blur, no gray wash) */}
              <div
                onClick={() => setMobileMenuOpen(false)}
                className={
                  noMotion
                    ? "absolute inset-0 bg-transparent"
                    : `docrun-drawer-backdrop absolute inset-0 bg-black/50 backdrop-blur-[2px] ${
                        mobileMenuOpen ? "opacity-100" : "opacity-0"
                      }`
                }
              />

              {/* Left Navigation Panel (instant mount with crisp border in E-Ink / Ink edition) */}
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
                className={
                  noMotion
                    ? "docrun-popover absolute inset-y-0 left-0 flex h-full w-[78vw] max-w-[min(82vw,24rem)] flex-col overflow-hidden border-r-2 border-slate-700 bg-slate-950"
                    : `docrun-popover docrun-drawer-panel absolute inset-y-0 left-0 flex h-full w-[78vw] max-w-[min(82vw,24rem)] flex-col overflow-hidden border-r border-slate-700/80 shadow-2xl ${
                        mobileMenuOpen
                          ? "docrun-drawer-open"
                          : "docrun-drawer-closed"
                      }`
                }
              >
                {/* Drawer Header */}
                <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-3">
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
                <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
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

                  {/* Quick Global Zoom Strip (Phone & Tablet Touch Controls) */}
                  <div className="mb-3 rounded-xl border border-slate-800/90 bg-slate-950/50 p-2.5">
                    <div className="mb-2 flex items-center justify-between px-0.5 text-[11px] font-medium text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <ZoomIn className="h-3.5 w-3.5 text-sky-400" />
                        <span>{isEn ? "Global Zoom" : "整体放大 / 缩放"}</span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[11px] font-semibold text-sky-300">
                          {uiZoom}%
                        </span>
                        {uiZoom !== UI_ZOOM_DEFAULT && (
                          <button
                            type="button"
                            onClick={() => setZoomPct(UI_ZOOM_DEFAULT)}
                            className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 active:bg-slate-800"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            <span>{isEn ? "Reset" : "还原"}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="mb-2 grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
                      <button
                        type="button"
                        disabled={uiZoom <= UI_ZOOM_MIN}
                        onClick={() => adjustZoom(-10)}
                        className="flex items-center justify-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 py-2 text-xs font-medium text-slate-200 active:bg-sky-500/20 disabled:opacity-40"
                      >
                        <Minus className="h-3.5 w-3.5" />
                        <span>{isEn ? "Smaller" : "缩小"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setZoomPct(UI_ZOOM_DEFAULT)}
                        className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 font-mono text-xs font-semibold text-sky-300 active:bg-slate-800"
                        title={isEn ? "Reset to 100%" : "点此还原 100%"}
                      >
                        {uiZoom}%
                      </button>
                      <button
                        type="button"
                        disabled={uiZoom >= UI_ZOOM_MAX}
                        onClick={() => adjustZoom(10)}
                        className="flex items-center justify-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 py-2 text-xs font-medium text-sky-200 active:bg-sky-500/30 disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{isEn ? "Larger" : "放大"}</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {[90, 100, 115, 125, 140, 160, 180, 200].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => setZoomPct(pct)}
                          className={`rounded-md border py-1 font-mono text-[10px] transition ${
                            uiZoom === pct
                              ? "border-sky-500/60 bg-sky-500/20 font-semibold text-sky-200"
                              : "border-slate-800/80 bg-slate-900/50 text-slate-400 active:bg-slate-800"
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Section 1: Reader & Knowledge Shortcuts (Prioritized for Mobile & DocRun Ink) */}
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
                    阅读与知识
                  </div>
                  {[
                    {
                      label: "导入电子书（EPUB / AZW3 / PDF）",
                      icon: <BookPlus className="h-4 w-4 text-emerald-400" />,
                      action: onImportEbook,
                    },
                    ...(onOpenWebReader
                      ? [
                          {
                            label: "网页链接净化阅读…",
                            icon: <Globe className="h-4 w-4 text-sky-400" />,
                            action: onOpenWebReader,
                          },
                        ]
                      : []),
                    ...(onOpenHighlightsHub
                      ? [
                          {
                            label: "全局高亮与批注汇总（读书笔记）",
                            icon: <Highlighter className="h-4 w-4 text-amber-400" />,
                            action: onOpenHighlightsHub,
                          },
                        ]
                      : []),
                    ...(onOpenFlashcards
                      ? [
                          {
                            label: "FSRS 间隔重复闪卡复习",
                            icon: <Sparkles className="h-4 w-4 text-sky-400" />,
                            action: onOpenFlashcards,
                          },
                        ]
                      : []),
                    ...(onOpenCalendarStats
                      ? [
                          {
                            label: "日记月历与阅读/写作统计",
                            icon: <Calendar className="h-4 w-4 text-sky-400" />,
                            action: onOpenCalendarStats,
                          },
                        ]
                      : []),
                    ...(onOpenAiAssistant
                      ? [
                          {
                            label: "AI 助手（Antigravity ACP / BYOK）",
                            icon: <Sparkles className="h-4 w-4 text-sky-400" />,
                            action: onOpenAiAssistant,
                          },
                        ]
                      : []),
                  ].map((entry) => (
                    <button
                      key={entry.label}
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        entry.action();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-xs text-slate-200 active:bg-sky-500/20"
                    >
                      {entry.icon}
                      <span>{entry.label}</span>
                    </button>
                  ))}

                  <div className="my-2 border-t border-slate-800" />

                  {/* Section 2: Notes & Core Settings */}
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
                    笔记与设置
                  </div>
                  {[
                    {
                      label: t("menu.newNote"),
                      icon: <FilePlus2 className="h-4 w-4 text-sky-400" />,
                      action: onNewNote,
                    },
                    {
                      label: t("menu.dailyNote"),
                      icon: <Calendar className="h-4 w-4 text-amber-400" />,
                      action: onOpenDailyNote,
                    },
                    {
                      label: "打开本地 Markdown 文档",
                      icon: <FolderInput className="h-4 w-4 text-sky-400" />,
                      action: onOpenLocalMarkdown,
                    },
                    {
                      label: "导入 Markdown 到笔记库",
                      icon: <FileUp className="h-4 w-4 text-emerald-400" />,
                      action: onImportMarkdown,
                    },
                    {
                      label: t("menu.commandPalette"),
                      icon: <Search className="h-4 w-4 text-slate-400" />,
                      action: onOpenCommandPalette,
                    },
                    {
                      label: t("menu.settings"),
                      icon: <Settings className="h-4 w-4 text-sky-400" />,
                      action: onOpenSettings,
                    },
                  ].map((entry) => (
                    <button
                      key={entry.label}
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        entry.action();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-xs text-slate-200 active:bg-sky-500/20"
                    >
                      {entry.icon}
                      <span>{entry.label}</span>
                    </button>
                  ))}

                  <div className="my-2 border-t border-slate-800" />

                  {/* Section 2: Sync, Export & Updates */}
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
                    同步与关于
                  </div>
                  {[
                    ...(onOpenRemoteAiWorkbench
                      ? [
                          {
                            label: remoteClientConnected
                              ? "远程 AI 工作台（已联机）"
                              : "5G 远程 CLI 工作台",
                            icon: (
                              <Terminal
                                className={`h-4 w-4 ${
                                  remoteClientConnected
                                    ? "text-emerald-400"
                                    : "text-sky-400"
                                }`}
                              />
                            ),
                            action: onOpenRemoteAiWorkbench,
                          },
                        ]
                      : []),
                    {
                      label: t("menu.companion"),
                      icon: <Wifi className="h-4 w-4 text-emerald-400" />,
                      action: onOpenCompanion,
                    },
                    {
                      label: t("menu.exportMd"),
                      icon: <Download className="h-4 w-4 text-slate-400" />,
                      action: onExportMarkdown,
                    },
                    {
                      label: "关于与检查更新",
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

        {!compactBar && (
          <span className="mx-1.5 inline-block h-4 w-px shrink-0 bg-slate-800" />
        )}

        {!compactBar && !aiWorkbenchMode && (
        <button
          type="button"
          onClick={onToggleSidebar}
          className={`inline-flex shrink-0 rounded-md p-1.5 transition ${
            showSidebar
              ? "text-slate-300 hover:bg-slate-800"
              : "text-slate-500 hover:bg-slate-800 hover:text-slate-200"
          }`}
          title="显示/隐藏侧边栏 (Ctrl+B)"
        >
          <PanelLeft className="h-3.5 w-3.5" />
        </button>
        )}

        {!aiWorkbenchMode && activeNotePath && !ultraCompactBar && (
          <>
            <span
              className="min-w-0 max-w-[240px] flex-initial truncate pl-1.5 font-mono text-xs text-slate-300"
              title={activeNotePath}
            >
              {activeNotePath}
            </span>
            <button
              type="button"
              onClick={onSave}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-slate-400 transition hover:bg-slate-800"
              title="Ctrl+S 手动保存"
            >
              {saveState === "saved" ? (
                <Check className="h-3 w-3 shrink-0 text-emerald-400" />
              ) : saveState === "saving" ? (
                <span>{t("bar.saving")}</span>
              ) : (
                <>
                  <Save className="h-3 w-3 shrink-0 text-amber-300" />
                  <span className="text-amber-300">{t("bar.unsaved")}</span>
                </>
              )}
            </button>
          </>
        )}

        {/* Flexible Center Drag Region (full header height across both normal and compact desktop layouts) */}
        {isDesktopTauri && (
          <div data-tauri-drag-region className="h-full min-w-2 flex-1" />
        )}
      </div>

      {/* Right: Search + Sandbox Badge + Mode Toggle + Reader Toggle + Window Controls */}
      <div className="flex h-full shrink-0 items-center gap-1 whitespace-nowrap sm:gap-1.5">
        {!compactBar && !aiWorkbenchMode && (
        <button
          type="button"
          onClick={onOpenCommandPalette}
          className="group flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/70 px-2 text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-slate-100"
          title={`${t("menu.commandPalette")} (${keybindings.commandPalette})`}
        >
          <Search className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-sky-400" />
          <span>{t("bar.search")}</span>
          <kbd className="rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-500">
            {keybindings.commandPalette}
          </kbd>
        </button>
        )}

        {!compactBar && !aiWorkbenchMode && effectiveBarWidth >= 1280 && (
        <button
          type="button"
          onClick={onOpenCalendarStats ?? onOpenDailyNote}
          className="group flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/60 px-2 text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-slate-100"
          title="日记月历与写作阅读统计热力图"
        >
          <Calendar className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-sky-400" />
          <span>{t("bar.daily")}</span>
        </button>
        )}

        {!compactBar && !aiWorkbenchMode && effectiveBarWidth >= 1060 && (
        <button
          type="button"
          onClick={onOpenGraph}
          className="group flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/60 px-2 text-[11px] text-slate-400 transition hover:border-sky-500/40 hover:text-slate-100"
          title={t("menu.graph")}
        >
          <Network className="h-3 w-3 shrink-0 text-slate-400 transition group-hover:text-sky-400" />
          <span>{t("bar.graph")}</span>
        </button>
        )}

        {!compactBar && remoteHostPeerCount > 0 && (
          <button
            type="button"
            data-tauri-drag-region="false"
            onClick={onOpenCompanion}
            className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25"
            title={`当前有 ${remoteHostPeerCount} 台移动设备通过端到端加密远程联机，点击管理或断开`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <span>手机已联机 ({remoteHostPeerCount})</span>
          </button>
        )}

        {compactBar && onOpenRemoteAiWorkbench && (
          <button
            type="button"
            onClick={onOpenRemoteAiWorkbench}
            className={`flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] transition ${
              remoteClientConnected
                ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300"
                : "border-slate-800/90 bg-slate-950/60 text-slate-300 hover:border-sky-500/40"
            }`}
            title={
              remoteClientConnected
                ? "已联机到远程电脑 · 点击打开远程 CLI 工作台"
                : "5G 远程联机操控电脑端 CLI"
            }
          >
            <Terminal className="h-3 w-3 shrink-0" />
            <span>{remoteClientConnected ? "CLI 已连" : "CLI"}</span>
          </button>
        )}

        {compactBar && onCloudSync && (
          <button
            type="button"
            disabled={cloudSyncBusy}
            onClick={onCloudSync}
            className="group relative flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/60 px-2 text-[11px] text-slate-300 transition hover:border-sky-500/40 hover:text-slate-100 disabled:opacity-60"
            title={
              cloudSyncConfigured
                ? isEn
                  ? `Sync now (${cloudSyncLabel ?? "Cloud"})`
                  : `立即双向同步（${cloudSyncLabel ?? "云同步"}）`
                : isEn
                  ? "Configure Cloud Sync"
                  : "配置云同步（百度网盘 / WebDAV / S3 / Git）"
            }
          >
            {cloudSyncBusy ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
            ) : (
              <Cloud
                className={`h-3 w-3 shrink-0 transition ${
                  cloudSyncConfigured
                    ? "text-sky-400"
                    : "text-slate-400 group-hover:text-sky-400"
                }`}
              />
            )}
            <span className="hidden xl:inline">
              {cloudSyncBusy
                ? isEn
                  ? "Syncing"
                  : "同步中"
                : isEn
                  ? "Sync"
                  : "云同步"}
            </span>
            {cloudSyncConfigured && !cloudSyncBusy && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            )}
          </button>
        )}

        {/* Single Unified Editor Mode Cycle Button: 渲染 -> 源码 -> 分屏 (Desktop) / 渲染 <-> 源码 (Mobile) */}
        {!aiWorkbenchMode && (
        <button
          type="button"
          data-tauri-drag-region="false"
          onClick={() => {
            if (!compactBar && splitMode) {
              onToggleSplit();
              if (editorMode !== "wysiwyg") {
                onChangeEditorMode("wysiwyg");
              }
            } else if (editorMode === "wysiwyg") {
              onChangeEditorMode("source");
            } else if (!compactBar) {
              onToggleSplit();
            } else {
              onChangeEditorMode("wysiwyg");
            }
          }}
          className={`${editorModeToggleClassName} h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] transition ${
            (!compactBar && splitMode) || editorMode === "source"
              ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
              : "border-slate-800/90 bg-slate-950/70 text-slate-300 hover:border-sky-500/40 hover:text-slate-100"
          }`}
          title={
            compactBar
              ? editorMode === "wysiwyg"
                ? `当前：${t("bar.wysiwyg")} · 点击切换到${t("bar.source")}`
                : `当前：${t("bar.source")} · 点击切换到${t("bar.wysiwyg")}`
              : splitMode
                ? `当前：${t("bar.split")} · 点击切换回${t("bar.wysiwyg")} (${keybindings.toggleSplit})`
                : editorMode === "wysiwyg"
                  ? `当前：${t("bar.wysiwyg")} · 点击切换：${t("bar.wysiwyg")} → ${t("bar.source")} → ${t("bar.split")}`
                  : `当前：${t("bar.source")} · 点击切换到${t("bar.split")} (${keybindings.toggleSplit})`
          }
        >
          {!compactBar && splitMode ? (
            <>
              <Columns2 className="h-3 w-3 shrink-0" />
              <span>{t("bar.split")}</span>
            </>
          ) : editorMode === "source" ? (
            <>
              <Code className="h-3 w-3 shrink-0" />
              <span>{t("bar.source")}</span>
            </>
          ) : (
            <>
              <Eye className="h-3 w-3 shrink-0 text-sky-400" />
              <span>{t("bar.wysiwyg")}</span>
            </>
          )}
        </button>
        )}

        {/* Custom Desktop Window Controls */}
        {isDesktopTauri && (
          <div
            data-tauri-drag-region="false"
            className="ml-1 flex shrink-0 items-center border-l border-slate-800/80 pl-1"
          >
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
              onClick={() => handleToggleMaximize()}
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

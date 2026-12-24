import { invoke } from "@tauri-apps/api/core";
import { isMobilePlatform } from "./ipc";

export const UI_ZOOM_MIN = 75;
export const UI_ZOOM_MAX = 200;
export const UI_ZOOM_DEFAULT = 100;
export const UI_ZOOM_PRESETS = [85, 100, 115, 125, 140, 160, 180, 200] as const;
export const DEFAULT_GITHUB_MIRROR_URL = "https://github.godloveus.cn.eu.org";

export function clampUiZoom(pct: number): number {
  if (!Number.isFinite(pct)) return UI_ZOOM_DEFAULT;
  return Math.round(Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, pct)));
}

export function stepUiZoom(current: number, delta: number): number {
  return clampUiZoom(current + delta);
}

export type AppLanguage = "zh-CN" | "en";
export type EinkNavMode = "paginated" | "scroll";
export type SyncProviderId = "none" | "baidu" | "webdav" | "s3" | "git";
export type SyncConflictStrategy = "newest_wins" | "keep_conflict";
export type BackupTargetId = "local" | "baidu" | "webdav" | "s3" | "git";
export type ContentWidthMode = "narrow" | "standard" | "wide" | "full";
export type ProseFontFamily = "sans" | "serif" | "mono";
export type UiFontPreset =
  | "system"
  | "noto-sans"
  | "noto-serif"
  | "lxgw-wenkai"
  | "pingfang"
  | "inter"
  | "georgia"
  | "custom";
export type CodeFontPreset =
  | "jetbrains"
  | "fira-code"
  | "cascadia"
  | "sarasa"
  | "source-code"
  | "consolas"
  | "system-mono"
  | "custom";

export type ShortcutActionId =
  | "commandPalette"
  | "save"
  | "newNote"
  | "toggleMode"
  | "toggleSidebar"
  | "toggleReader"
  | "openSettings"
  | "globalReplace"
  | "openTemplates"
  | "openHistory"
  | "toggleSplit";

export const DEFAULT_KEYBINDINGS: Record<ShortcutActionId, string> = {
  commandPalette: "Ctrl+K",
  save: "Ctrl+S",
  newNote: "Ctrl+N",
  toggleMode: "Ctrl+/",
  toggleSidebar: "Ctrl+B",
  toggleReader: "Ctrl+\\",
  openSettings: "Ctrl+,",
  globalReplace: "Ctrl+Shift+H",
  openTemplates: "Ctrl+Shift+T",
  openHistory: "Ctrl+Shift+Y",
  toggleSplit: "Ctrl+Shift+\\",
};

export interface AppSettings {
  language: AppLanguage;
  einkNavMode: EinkNavMode;
  defaultEditorMode: "wysiwyg" | "source";
  restoreLastNote: boolean;
  showStatusBar: boolean;
  uiZoom: number;
  uiFontFamily: UiFontPreset;
  customUiFont: string;
  codeFontFamily: CodeFontPreset;
  customCodeFont: string;
  fontSize: number;
  lineHeight: number;
  contentWidth: ContentWidthMode;
  fontFamily: ProseFontFamily;
  autoSave: boolean;
  autoSaveDelayMs: number;
  tabSize: 2 | 4;
  dailyDir: string;
  clippingsDir: string;
  autoLocalizeImages: boolean;
  autoBackupOnOpen: boolean;
  maxBackups: number;
  dailyWordGoal: number;
  sandboxTimeoutSecs: number;
  rssAutoRefreshOnOpen: boolean;
  rssAutoRefreshMins: number;
  syncProvider: SyncProviderId;
  syncConflictStrategy: SyncConflictStrategy;
  autoSyncOnOpen: boolean;
  autoSyncAfterSave: boolean;
  autoSyncIntervalMins: number;
  autoCleanOrphansOnSync: boolean;
  s3SyncPrefix: string;
  backupTargets: BackupTargetId[];
  baiduBackupRoot: string;
  webdavBackupRoot: string;
  cloudBackupTimestamped: boolean;
  githubMirrorUrl: string;
  keybindings: Record<ShortcutActionId, string>;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  language: "zh-CN",
  einkNavMode: "paginated",
  defaultEditorMode: "wysiwyg",
  restoreLastNote: true,
  showStatusBar: true,
  uiZoom: 100,
  uiFontFamily: "system",
  customUiFont: "",
  codeFontFamily: "jetbrains",
  customCodeFont: "",
  fontSize: 15,
  lineHeight: 1.75,
  contentWidth: "standard",
  fontFamily: "sans",
  autoSave: true,
  autoSaveDelayMs: 800,
  tabSize: 2,
  dailyDir: "daily",
  clippingsDir: "clippings",
  autoLocalizeImages: true,
  autoBackupOnOpen: false,
  maxBackups: 10,
  dailyWordGoal: 1000,
  sandboxTimeoutSecs: 15,
  rssAutoRefreshOnOpen: true,
  rssAutoRefreshMins: 30,
  syncProvider: "none",
  syncConflictStrategy: "newest_wins",
  autoSyncOnOpen: true,
  autoSyncAfterSave: true,
  autoSyncIntervalMins: 10,
  autoCleanOrphansOnSync: false,
  s3SyncPrefix: "DocRunVault",
  backupTargets: ["local"],
  baiduBackupRoot: "/apps/docrun/Backups",
  webdavBackupRoot: "DocRunBackups",
  cloudBackupTimestamped: false,
  githubMirrorUrl: DEFAULT_GITHUB_MIRROR_URL,
  keybindings: { ...DEFAULT_KEYBINDINGS },
};

export const UI_FONT_OPTIONS: {
  id: UiFontPreset;
  labelZh: string;
  labelEn: string;
  stack: string;
}[] = [
  {
    id: "system",
    labelZh: "系统默认（Inter / 思源黑体 / 苹方）",
    labelEn: "System Default (Inter / CJK Sans)",
    stack:
      '"Inter", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif',
  },
  {
    id: "noto-sans",
    labelZh: "思源黑体 (Noto Sans CJK SC)",
    labelEn: "Noto Sans CJK SC / Source Han Sans",
    stack:
      '"Noto Sans CJK SC", "Source Han Sans SC", "Source Han Sans CN", "PingFang SC", sans-serif',
  },
  {
    id: "noto-serif",
    labelZh: "思源宋体 (Noto Serif CJK SC)",
    labelEn: "Noto Serif CJK SC / Source Han Serif",
    stack:
      '"Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", "SimSun", Georgia, serif',
  },
  {
    id: "lxgw-wenkai",
    labelZh: "霞鹜文楷 (LXGW WenKai)",
    labelEn: "LXGW WenKai (Kaiti)",
    stack:
      '"LXGW WenKai", "LXGW WenKai Screen", "Kaiti SC", "STKaiti", "KaiTi", serif',
  },
  {
    id: "pingfang",
    labelZh: "苹方 / 微软雅黑",
    labelEn: "PingFang SC / Microsoft YaHei",
    stack:
      '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "WenQuanYi Micro Hei", sans-serif',
  },
  {
    id: "inter",
    labelZh: "Inter / Segoe UI",
    labelEn: "Inter / Segoe UI",
    stack:
      '"Inter", "Segoe UI", "Roboto", "Noto Sans CJK SC", system-ui, sans-serif',
  },
  {
    id: "georgia",
    labelZh: "Georgia 经典阅读衬线",
    labelEn: "Georgia Editorial Serif",
    stack: 'Georgia, Cambria, "Noto Serif CJK SC", "Times New Roman", serif',
  },
  {
    id: "custom",
    labelZh: "自定义本机字体...",
    labelEn: "Custom Installed Font...",
    stack:
      '"Inter", "Noto Sans CJK SC", "PingFang SC", system-ui, sans-serif',
  },
];

export const CODE_FONT_OPTIONS: {
  id: CodeFontPreset;
  labelZh: string;
  labelEn: string;
  stack: string;
}[] = [
  {
    id: "jetbrains",
    labelZh: "JetBrains Mono（默认）",
    labelEn: "JetBrains Mono (Default)",
    stack:
      '"JetBrains Mono", "Fira Code", "Noto Sans Mono CJK SC", ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  {
    id: "fira-code",
    labelZh: "Fira Code",
    labelEn: "Fira Code",
    stack:
      '"Fira Code", "JetBrains Mono", "Noto Sans Mono CJK SC", ui-monospace, monospace',
  },
  {
    id: "cascadia",
    labelZh: "Cascadia Code / Mono",
    labelEn: "Cascadia Code / Mono",
    stack:
      '"Cascadia Code", "Cascadia Mono", "Consolas", "Noto Sans Mono CJK SC", ui-monospace, monospace',
  },
  {
    id: "sarasa",
    labelZh: "更纱黑体 (Sarasa Mono SC)",
    labelEn: "Sarasa Mono SC (CJK Aligned)",
    stack:
      '"Sarasa Mono SC", "Sarasa Term SC", "Noto Sans Mono CJK SC", ui-monospace, monospace',
  },
  {
    id: "source-code",
    labelZh: "Source Code Pro",
    labelEn: "Source Code Pro",
    stack:
      '"Source Code Pro", "Noto Sans Mono CJK SC", ui-monospace, Menlo, monospace',
  },
  {
    id: "consolas",
    labelZh: "Consolas / Menlo",
    labelEn: "Consolas / Menlo",
    stack: 'Consolas, Menlo, Monaco, "Courier New", monospace',
  },
  {
    id: "system-mono",
    labelZh: "系统默认等宽字体",
    labelEn: "System Monospace",
    stack: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
  {
    id: "custom",
    labelZh: "自定义等宽字体...",
    labelEn: "Custom Monospace Font...",
    stack: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  },
];

const SETTINGS_STORAGE_KEY = "docrun_app_settings_v1";

function detectLegacySyncProvider(): SyncProviderId {
  if (typeof localStorage === "undefined") return "none";
  try {
    const baiduRaw = localStorage.getItem("docrun_baidu_pan_config_v1");
    if (baiduRaw) {
      const b = JSON.parse(baiduRaw) as { access_token?: string };
      if (b.access_token?.trim()) return "baidu";
    }
    const webdavRaw = localStorage.getItem("docrun_webdav_config_v1");
    if (webdavRaw) {
      const w = JSON.parse(webdavRaw) as { endpoint_url?: string };
      if (w.endpoint_url?.trim()) return "webdav";
    }
  } catch {
    // ignore
  }
  return "none";
}

function normalizeSyncProvider(raw: unknown): SyncProviderId {
  if (
    raw === "none" ||
    raw === "baidu" ||
    raw === "webdav" ||
    raw === "s3" ||
    raw === "git"
  ) {
    return raw;
  }
  return detectLegacySyncProvider();
}

function normalizeSyncConflictStrategy(raw: unknown): SyncConflictStrategy {
  return raw === "keep_conflict" ? "keep_conflict" : "newest_wins";
}

function normalizeBackupTargets(raw: unknown): BackupTargetId[] {
  if (!Array.isArray(raw)) return ["local"];
  const valid: BackupTargetId[] = [];
  for (const item of raw) {
    if (
      (item === "local" ||
        item === "baidu" ||
        item === "webdav" ||
        item === "s3" ||
        item === "git") &&
      !valid.includes(item)
    ) {
      valid.push(item);
    }
  }
  return valid;
}

export function loadInitialSettings(): AppSettings {
  if (typeof localStorage === "undefined") {
    return {
      ...DEFAULT_APP_SETTINGS,
      keybindings: { ...DEFAULT_KEYBINDINGS },
    };
  }
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_APP_SETTINGS,
        syncProvider: detectLegacySyncProvider(),
        keybindings: { ...DEFAULT_KEYBINDINGS },
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      uiZoom: clampUiZoom(parsed.uiZoom ?? DEFAULT_APP_SETTINGS.uiZoom),
      fontSize: clampNumber(parsed.fontSize ?? DEFAULT_APP_SETTINGS.fontSize, 13, 22),
      lineHeight: clampNumber(
        parsed.lineHeight ?? DEFAULT_APP_SETTINGS.lineHeight,
        1.4,
        2.2
      ),
      maxBackups: clampNumber(
        parsed.maxBackups ?? DEFAULT_APP_SETTINGS.maxBackups,
        1,
        50
      ),
      dailyWordGoal: clampNumber(
        parsed.dailyWordGoal ?? DEFAULT_APP_SETTINGS.dailyWordGoal,
        0,
        50000
      ),
      sandboxTimeoutSecs: clampNumber(
        parsed.sandboxTimeoutSecs ?? DEFAULT_APP_SETTINGS.sandboxTimeoutSecs,
        3,
        120
      ),
      rssAutoRefreshOnOpen:
        typeof parsed.rssAutoRefreshOnOpen === "boolean"
          ? parsed.rssAutoRefreshOnOpen
          : DEFAULT_APP_SETTINGS.rssAutoRefreshOnOpen,
      rssAutoRefreshMins: clampNumber(
        parsed.rssAutoRefreshMins ?? DEFAULT_APP_SETTINGS.rssAutoRefreshMins,
        0,
        1440
      ),
      syncProvider: normalizeSyncProvider(parsed.syncProvider),
      syncConflictStrategy: normalizeSyncConflictStrategy(
        parsed.syncConflictStrategy
      ),
      autoSyncOnOpen:
        typeof parsed.autoSyncOnOpen === "boolean"
          ? parsed.autoSyncOnOpen
          : DEFAULT_APP_SETTINGS.autoSyncOnOpen,
      autoSyncAfterSave:
        typeof parsed.autoSyncAfterSave === "boolean"
          ? parsed.autoSyncAfterSave
          : DEFAULT_APP_SETTINGS.autoSyncAfterSave,
      autoSyncIntervalMins: clampNumber(
        parsed.autoSyncIntervalMins ?? DEFAULT_APP_SETTINGS.autoSyncIntervalMins,
        0,
        1440
      ),
      autoCleanOrphansOnSync:
        typeof parsed.autoCleanOrphansOnSync === "boolean"
          ? parsed.autoCleanOrphansOnSync
          : DEFAULT_APP_SETTINGS.autoCleanOrphansOnSync,
      s3SyncPrefix:
        typeof parsed.s3SyncPrefix === "string" && parsed.s3SyncPrefix.trim()
          ? parsed.s3SyncPrefix.trim()
          : DEFAULT_APP_SETTINGS.s3SyncPrefix,
      backupTargets: normalizeBackupTargets(parsed.backupTargets),
      baiduBackupRoot:
        typeof parsed.baiduBackupRoot === "string" &&
        parsed.baiduBackupRoot.trim()
          ? parsed.baiduBackupRoot.trim()
          : DEFAULT_APP_SETTINGS.baiduBackupRoot,
      webdavBackupRoot:
        typeof parsed.webdavBackupRoot === "string" &&
        parsed.webdavBackupRoot.trim()
          ? parsed.webdavBackupRoot.trim()
          : DEFAULT_APP_SETTINGS.webdavBackupRoot,
      cloudBackupTimestamped:
        typeof parsed.cloudBackupTimestamped === "boolean"
          ? parsed.cloudBackupTimestamped
          : DEFAULT_APP_SETTINGS.cloudBackupTimestamped,
      githubMirrorUrl:
        typeof parsed.githubMirrorUrl === "string"
          ? parsed.githubMirrorUrl.trim()
          : DEFAULT_APP_SETTINGS.githubMirrorUrl,
      keybindings: {
        ...DEFAULT_KEYBINDINGS,
        ...(parsed.keybindings ?? {}),
      },
    };
  } catch {
    return {
      ...DEFAULT_APP_SETTINGS,
      syncProvider: detectLegacySyncProvider(),
      keybindings: { ...DEFAULT_KEYBINDINGS },
    };
  }
}

export function persistSettings(settings: AppSettings): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota errors
  }
}

function clampNumber(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

const WIDTH_MAP: Record<ContentWidthMode, string> = {
  narrow: "640px",
  standard: "768px",
  wide: "960px",
  full: "100%",
};

function sanitizeCustomFontName(raw: string): string {
  return raw.replace(/[;"'{}<>\\]/g, "").trim();
}

export function resolveUiFontStack(settings: AppSettings): string {
  if (settings.uiFontFamily === "custom") {
    const custom = sanitizeCustomFontName(settings.customUiFont);
    if (custom) {
      return `"${custom}", "Noto Sans CJK SC", "PingFang SC", system-ui, sans-serif`;
    }
  }
  return (
    UI_FONT_OPTIONS.find((f) => f.id === settings.uiFontFamily)?.stack ??
    UI_FONT_OPTIONS[0].stack
  );
}

export function resolveCodeFontStack(settings: AppSettings): string {
  if (settings.codeFontFamily === "custom") {
    const custom = sanitizeCustomFontName(settings.customCodeFont);
    if (custom) {
      return `"${custom}", "JetBrains Mono", "Noto Sans Mono CJK SC", ui-monospace, monospace`;
    }
  }
  return (
    CODE_FONT_OPTIONS.find((f) => f.id === settings.codeFontFamily)?.stack ??
    CODE_FONT_OPTIONS[0].stack
  );
}

function resolveProseFontStack(
  settings: AppSettings,
  uiStack: string,
  codeStack: string
): string {
  if (settings.fontFamily === "mono") return codeStack;
  if (settings.fontFamily === "serif") {
    if (
      settings.uiFontFamily === "noto-serif" ||
      settings.uiFontFamily === "lxgw-wenkai" ||
      settings.uiFontFamily === "georgia" ||
      (settings.uiFontFamily === "custom" && settings.customUiFont.trim())
    ) {
      return uiStack;
    }
    return '"Noto Serif CJK SC", "Songti SC", "Source Han Serif SC", Georgia, Cambria, serif';
  }
  return uiStack;
}

function isTauriDesktopEnv(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

function applyCssRootZoom(root: HTMLElement, zoomPct: number, factor: number): void {
  root.style.setProperty("--docrun-css-zoom", String(factor));
  if (zoomPct === UI_ZOOM_DEFAULT) {
    root.style.fontSize = "";
    root.removeAttribute("data-css-zoom");
  } else {
    root.style.fontSize = `${factor * 16}px`;
    root.setAttribute("data-css-zoom", "true");
  }
}

/** Apply typography, fonts, and UI zoom directly to `<html>` (and native WebView zoom on desktop Tauri). */
export function applyTypographyToDocument(settings: AppSettings): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const uiStack = resolveUiFontStack(settings);
  const codeStack = resolveCodeFontStack(settings);
  const proseStack = resolveProseFontStack(settings, uiStack, codeStack);

  root.style.setProperty("--docrun-ui-font", uiStack);
  root.style.setProperty("--docrun-code-font", codeStack);
  root.style.setProperty("--docrun-prose-font", proseStack);
  // Express prose base font-size in rem so mobile/tablet CSS root zoom scales prose seamlessly
  // while remaining exact `settings.fontSize` px at 100% or under native desktop WebView zoom.
  root.style.setProperty("--docrun-font-size", `${settings.fontSize / 16}rem`);
  root.style.setProperty("--docrun-line-height", String(settings.lineHeight));
  root.style.setProperty(
    "--docrun-prose-max-width",
    WIDTH_MAP[settings.contentWidth] ?? "768px"
  );

  const zoomPct = clampUiZoom(settings.uiZoom ?? UI_ZOOM_DEFAULT);
  const factor = zoomPct / 100;
  root.style.setProperty("--docrun-ui-zoom", String(factor));

  if (isTauriDesktopEnv() && !isMobilePlatform()) {
    void invoke<number>("set_ui_zoom", { factor })
      .then(() => {
        // Native WebView zoom handles full-window scaling crisply; keep root rem at 16px.
        root.style.fontSize = "";
        root.style.setProperty("--docrun-css-zoom", "1");
        root.removeAttribute("data-css-zoom");
      })
      .catch(() => {
        // Fallback when running on mobile or against an older backend binary
        applyCssRootZoom(root, zoomPct, factor);
      });
  } else {
    applyCssRootZoom(root, zoomPct, factor);
  }
}

/** Format a KeyboardEvent into a canonical shortcut string like `Ctrl+Shift+H` or `Ctrl+,`. */
export function formatShortcutFromEvent(e: KeyboardEvent): string | null {
  const key = e.key;
  if (
    key === "Control" ||
    key === "Shift" ||
    key === "Alt" ||
    key === "Meta"
  ) {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.shiftKey) parts.push("Shift");
  if (e.altKey) parts.push("Alt");
  if (parts.length === 0) return null;

  const normalizedKey =
    key.length === 1 ? key.toUpperCase() : key;
  parts.push(normalizedKey);
  return parts.join("+");
}

/** Check whether a KeyboardEvent matches a configured binding like `Ctrl+Shift+H` or `Ctrl+,`. */
export function matchesShortcut(e: KeyboardEvent, binding: string): boolean {
  if (!binding.trim()) return false;
  const tokens = binding.split("+").map((s) => s.trim());
  const wantCtrl = tokens.some((t) => t.toLowerCase() === "ctrl" || t.toLowerCase() === "mod");
  const wantShift = tokens.some((t) => t.toLowerCase() === "shift");
  const wantAlt = tokens.some((t) => t.toLowerCase() === "alt");
  const mainKey = tokens[tokens.length - 1]?.toLowerCase() ?? "";
  if (!mainKey) return false;

  const hasCtrl = e.ctrlKey || e.metaKey;
  if (hasCtrl !== wantCtrl) return false;
  if (e.shiftKey !== wantShift) return false;
  if (e.altKey !== wantAlt) return false;

  return e.key.toLowerCase() === mainKey;
}

export type AppTheme =
  | "dark"
  | "nord"
  | "forest"
  | "espresso"
  | "light"
  | "eink"
  | "sepia"
  | "matcha"
  | "rose";

export interface MermaidPalette {
  darkMode: boolean;
  background: string;
  primaryColor: string;
  primaryTextColor: string;
  primaryBorderColor: string;
  secondaryColor: string;
  tertiaryColor: string;
  lineColor: string;
  textColor: string;
}

export interface ThemeOption {
  id: AppTheme;
  name: string;
  shortName: string;
  group: "light" | "dark";
  description: string;
  swatchBg: string;
  swatchAccent: string;
  systemBarBg: string;
  highlightSkyLabel: string;
  reader: {
    bg: string;
    text: string;
    muted: string;
    border: string;
    cardBg: string;
  };
  mermaid: MermaidPalette;
}

export const APP_THEMES: readonly ThemeOption[] = [
  {
    id: "light",
    name: "晴雪明亮",
    shortName: "明亮",
    group: "light",
    description: "纯白纸面 · 清爽天蓝",
    swatchBg: "#ffffff",
    swatchAccent: "#0284c7",
    systemBarBg: "#f4f7fb",
    highlightSkyLabel: "湖水蓝高亮",
    reader: {
      bg: "bg-[#ffffff]",
      text: "text-[#1e293b]",
      muted: "text-[#64748b]",
      border: "border-[#e2e8f0]",
      cardBg: "bg-[#f8fafc]",
    },
    mermaid: {
      darkMode: false,
      background: "#f8fafc",
      primaryColor: "#e0f2fe",
      primaryTextColor: "#0f172a",
      primaryBorderColor: "#0284c7",
      secondaryColor: "#f1f5f9",
      tertiaryColor: "#ffffff",
      lineColor: "#475569",
      textColor: "#1e293b",
    },
  },
  {
    id: "eink",
    name: "水墨纯黑",
    shortName: "水墨",
    group: "light",
    description: "纯白高对比 · 零动画无残影",
    swatchBg: "#ffffff",
    swatchAccent: "#000000",
    systemBarBg: "#ffffff",
    highlightSkyLabel: "深墨高亮",
    reader: {
      bg: "bg-[#ffffff]",
      text: "text-[#000000]",
      muted: "text-[#333333]",
      border: "border-[#111111]",
      cardBg: "bg-[#ffffff]",
    },
    mermaid: {
      darkMode: false,
      background: "#ffffff",
      primaryColor: "#ffffff",
      primaryTextColor: "#000000",
      primaryBorderColor: "#000000",
      secondaryColor: "#f5f5f5",
      tertiaryColor: "#ffffff",
      lineColor: "#000000",
      textColor: "#000000",
    },
  },
  {
    id: "sepia",
    name: "护眼羊皮纸",
    shortName: "羊皮纸",
    group: "light",
    description: "暖米纸张 · 赤陶赭棕",
    swatchBg: "#efe1c6",
    swatchAccent: "#a4491d",
    systemBarBg: "#f2e8d5",
    highlightSkyLabel: "赤陶棕高亮",
    reader: {
      bg: "bg-[#fbf6ec]",
      text: "text-[#3b2f22]",
      muted: "text-[#73614c]",
      border: "border-[#dfd2bc]",
      cardBg: "bg-[#f2e8d5]",
    },
    mermaid: {
      darkMode: false,
      background: "#f5ede0",
      primaryColor: "#efe1cc",
      primaryTextColor: "#241b12",
      primaryBorderColor: "#a4491d",
      secondaryColor: "#e7d8c0",
      tertiaryColor: "#fbf6ec",
      lineColor: "#73614c",
      textColor: "#33271a",
    },
  },
  {
    id: "matcha",
    name: "抹茶护眼",
    shortName: "抹茶",
    group: "light",
    description: "豆沙淡绿 · 松柏墨绿",
    swatchBg: "#ddebd8",
    swatchAccent: "#2a8252",
    systemBarBg: "#e5efe2",
    highlightSkyLabel: "松翠绿高亮",
    reader: {
      bg: "bg-[#f2f7f0]",
      text: "text-[#1f2e22]",
      muted: "text-[#556b58]",
      border: "border-[#cddfce]",
      cardBg: "bg-[#e5efe2]",
    },
    mermaid: {
      darkMode: false,
      background: "#eaf2e7",
      primaryColor: "#d9ead6",
      primaryTextColor: "#17241a",
      primaryBorderColor: "#2a8252",
      secondaryColor: "#e5efe2",
      tertiaryColor: "#f2f7f0",
      lineColor: "#4f6652",
      textColor: "#1f2e22",
    },
  },
  {
    id: "rose",
    name: "晨雾玫瑰",
    shortName: "玫瑰",
    group: "light",
    description: "暖粉纸面 · 烟熏玫瑰",
    swatchBg: "#f5e6e4",
    swatchAccent: "#b4506e",
    systemBarBg: "#f2e9e1",
    highlightSkyLabel: "玫瑰粉高亮",
    reader: {
      bg: "bg-[#faf4ed]",
      text: "text-[#393352]",
      muted: "text-[#736d8a]",
      border: "border-[#e2d6cf]",
      cardBg: "bg-[#f2e9e1]",
    },
    mermaid: {
      darkMode: false,
      background: "#f4ebe4",
      primaryColor: "#f2dfe3",
      primaryTextColor: "#2b2542",
      primaryBorderColor: "#b4506e",
      secondaryColor: "#ece2dc",
      tertiaryColor: "#faf4ed",
      lineColor: "#736d8a",
      textColor: "#393352",
    },
  },
  {
    id: "dark",
    name: "极夜暗黑",
    shortName: "暗黑",
    group: "dark",
    description: "深邃蓝黑 · 晴空天蓝",
    swatchBg: "#0f172a",
    swatchAccent: "#38bdf8",
    systemBarBg: "#0f172a",
    highlightSkyLabel: "湖水蓝高亮",
    reader: {
      bg: "bg-[#020617]",
      text: "text-[#e2e8f0]",
      muted: "text-[#94a3b8]",
      border: "border-[#1e293b]",
      cardBg: "bg-[#0f172a]",
    },
    mermaid: {
      darkMode: true,
      background: "#0b1220",
      primaryColor: "#1e293b",
      primaryTextColor: "#f1f5f9",
      primaryBorderColor: "#38bdf8",
      secondaryColor: "#0f172a",
      tertiaryColor: "#172033",
      lineColor: "#94a3b8",
      textColor: "#e2e8f0",
    },
  },
  {
    id: "nord",
    name: "北欧极光",
    shortName: "极光",
    group: "dark",
    description: "柔和灰蓝 · 冰川青蓝",
    swatchBg: "#2e3440",
    swatchAccent: "#88c0d0",
    systemBarBg: "#2e3440",
    highlightSkyLabel: "冰川青高亮",
    reader: {
      bg: "bg-[#242933]",
      text: "text-[#d8dee9]",
      muted: "text-[#9aa7bf]",
      border: "border-[#3b4252]",
      cardBg: "bg-[#2e3440]",
    },
    mermaid: {
      darkMode: true,
      background: "#29303c",
      primaryColor: "#3b4252",
      primaryTextColor: "#eceff4",
      primaryBorderColor: "#88c0d0",
      secondaryColor: "#2e3440",
      tertiaryColor: "#333a47",
      lineColor: "#9aa7bf",
      textColor: "#d8dee9",
    },
  },
  {
    id: "forest",
    name: "幽林墨绿",
    shortName: "幽林",
    group: "dark",
    description: "深炭林影 · 苔藓青绿",
    swatchBg: "#2d353b",
    swatchAccent: "#a7c080",
    systemBarBg: "#2d353b",
    highlightSkyLabel: "苔藓绿高亮",
    reader: {
      bg: "bg-[#232a2e]",
      text: "text-[#d3c6aa]",
      muted: "text-[#859289]",
      border: "border-[#3d484d]",
      cardBg: "bg-[#2d353b]",
    },
    mermaid: {
      darkMode: true,
      background: "#283035",
      primaryColor: "#374145",
      primaryTextColor: "#efe7d4",
      primaryBorderColor: "#a7c080",
      secondaryColor: "#2d353b",
      tertiaryColor: "#323b40",
      lineColor: "#9da9a0",
      textColor: "#d3c6aa",
    },
  },
  {
    id: "espresso",
    name: "咖啡暖黑",
    shortName: "咖啡",
    group: "dark",
    description: "深焙咖啡 · 焦糖琥珀",
    swatchBg: "#26211d",
    swatchAccent: "#e08e45",
    systemBarBg: "#26211d",
    highlightSkyLabel: "焦糖棕高亮",
    reader: {
      bg: "bg-[#1c1816]",
      text: "text-[#e3d5be]",
      muted: "text-[#a89984]",
      border: "border-[#38302a]",
      cardBg: "bg-[#26211d]",
    },
    mermaid: {
      darkMode: true,
      background: "#221d1a",
      primaryColor: "#362e28",
      primaryTextColor: "#fbf1c7",
      primaryBorderColor: "#e08e45",
      secondaryColor: "#26211d",
      tertiaryColor: "#2d2723",
      lineColor: "#a89984",
      textColor: "#e3d5be",
    },
  },
] as const;

export const THEME_BY_ID: Record<AppTheme, ThemeOption> = APP_THEMES.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<AppTheme, ThemeOption>
);

export function isAppTheme(value: unknown): value is AppTheme {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(THEME_BY_ID, value)
  );
}

interface DocRunAndroidBridge {
  setSystemBars?: (bgHex: string, isLight: boolean) => void;
  isEinkEdition?: () => boolean;
}

/**
 * Detect whether the app is running inside the dedicated DocRun Ink (E-Ink) Android APK.
 */
export function isEinkEdition(): boolean {
  if (typeof window === "undefined") return false;
  const bridge = (window as unknown as { DocRunAndroid?: DocRunAndroidBridge })
    .DocRunAndroid;
  try {
    if (bridge?.isEinkEdition?.() === true) return true;
  } catch {
    // ignore
  }
  return false;
}

/**
 * True ONLY when the `eink` skin (`data-theme="eink"`) is active so non-E-Ink themes
 * keep smooth sidebar, drawer, and transition animations even on DocRun Ink builds.
 */
export function isNoMotionMode(): boolean {
  if (typeof document !== "undefined") {
    return document.documentElement.dataset.theme === "eink";
  }
  return isEinkEdition();
}

let einkRuntimeInstalled = false;

/**
 * Mark `<html data-eink="true">` before first paint in DocRun Ink APK and intercept
 * any JS `{ behavior: "smooth" }` scroll calls globally so E-Ink devices never smear frames.
 */
export function installEinkNoMotionRuntime(): void {
  if (einkRuntimeInstalled || typeof window === "undefined") return;
  einkRuntimeInstalled = true;

  if (isEinkEdition() && typeof document !== "undefined") {
    document.documentElement.dataset.eink = "true";
  }

  const normalizeOpts = <T,>(arg: T): T => {
    if (
      isNoMotionMode() &&
      arg &&
      typeof arg === "object" &&
      "behavior" in (arg as Record<string, unknown>) &&
      (arg as Record<string, unknown>).behavior === "smooth"
    ) {
      return { ...(arg as Record<string, unknown>), behavior: "auto" } as T;
    }
    return arg;
  };

  if (typeof Element !== "undefined") {
    const origIntoView = Element.prototype.scrollIntoView;
    if (typeof origIntoView === "function") {
      Element.prototype.scrollIntoView = function (
        this: Element,
        arg?: boolean | ScrollIntoViewOptions
      ) {
        return origIntoView.call(this, normalizeOpts(arg));
      };
    }

    const origElScrollTo = Element.prototype.scrollTo as (
      ...a: unknown[]
    ) => void;
    if (typeof origElScrollTo === "function") {
      Element.prototype.scrollTo = function (
        this: Element,
        ...args: unknown[]
      ) {
        if (args.length === 1 && typeof args[0] === "object") {
          return origElScrollTo.call(this, normalizeOpts(args[0]));
        }
        return origElScrollTo.apply(this, args);
      } as typeof Element.prototype.scrollTo;
    }

    const origElScroll = Element.prototype.scroll as (...a: unknown[]) => void;
    if (typeof origElScroll === "function") {
      Element.prototype.scroll = function (this: Element, ...args: unknown[]) {
        if (args.length === 1 && typeof args[0] === "object") {
          return origElScroll.call(this, normalizeOpts(args[0]));
        }
        return origElScroll.apply(this, args);
      } as typeof Element.prototype.scroll;
    }

    const origElScrollBy = Element.prototype.scrollBy as (
      ...a: unknown[]
    ) => void;
    if (typeof origElScrollBy === "function") {
      Element.prototype.scrollBy = function (
        this: Element,
        ...args: unknown[]
      ) {
        if (args.length === 1 && typeof args[0] === "object") {
          return origElScrollBy.call(this, normalizeOpts(args[0]));
        }
        return origElScrollBy.apply(this, args);
      } as typeof Element.prototype.scrollBy;
    }
  }

  const origWinScrollTo = window.scrollTo as (...a: unknown[]) => void;
  if (typeof origWinScrollTo === "function") {
    window.scrollTo = function (...args: unknown[]) {
      if (args.length === 1 && typeof args[0] === "object") {
        return origWinScrollTo.call(window, normalizeOpts(args[0]));
      }
      return origWinScrollTo.apply(window, args);
    } as typeof window.scrollTo;
  }

  const origWinScrollBy = window.scrollBy as (...a: unknown[]) => void;
  if (typeof origWinScrollBy === "function") {
    window.scrollBy = function (...args: unknown[]) {
      if (args.length === 1 && typeof args[0] === "object") {
        return origWinScrollBy.call(window, normalizeOpts(args[0]));
      }
      return origWinScrollBy.apply(window, args);
    } as typeof window.scrollBy;
  }
}

/**
 * Sync Android native status/navigation bar color + icon contrast and PWA `<meta name="theme-color">`
 * so system bars blend seamlessly with the active DocRun theme.
 */
export function syncSystemBarsWithTheme(themeId: AppTheme): void {
  const meta = THEME_BY_ID[themeId] ?? THEME_BY_ID.light;
  const isLight = meta.group === "light";
  if (typeof document !== "undefined") {
    let tag = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!tag) {
      tag = document.createElement("meta");
      tag.name = "theme-color";
      document.head.appendChild(tag);
    }
    tag.content = meta.systemBarBg;
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (favicon) {
      favicon.href = themeId === "eink" ? "/icon-ink.svg" : "/icon.svg";
    }
  }
  if (typeof window !== "undefined") {
    const bridge = (window as unknown as { DocRunAndroid?: DocRunAndroidBridge })
      .DocRunAndroid;
    try {
      bridge?.setSystemBars?.(meta.systemBarBg, isLight);
    } catch {
      // Ignore if running outside Android WebView
    }
    // Sync native desktop window background (macOS NSWindow / WKWebView under-page)
    // so resizing or maximizing never flashes a mismatched black void in light/E-Ink themes.
    if ("__TAURI_INTERNALS__" in window && !bridge) {
      const invokeFn = (
        window as unknown as {
          __TAURI_INTERNALS__?: {
            invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__?.invoke;
      if (typeof invokeFn === "function") {
        void invokeFn("set_window_background_color", {
          hex: meta.swatchBg,
        }).catch(() => {});
      }
    }
  }
}

import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import ErrorBoundary from "./components/ErrorBoundary";
import {
  installEinkNoMotionRuntime,
  isAppTheme,
  isEinkEdition,
} from "./lib/themes";
import "./index.css";

installEinkNoMotionRuntime();

// Apply persisted DocRun theme & transparent frameless flag synchronously before first paint
try {
  const savedTheme = localStorage.getItem("docrun_app_theme_v1");
  document.documentElement.dataset.theme = isAppTheme(savedTheme)
    ? savedTheme
    : isEinkEdition()
      ? "eink"
      : "dark";
  const isDesktopTauri =
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) &&
    !/android|iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isDesktopTauri) {
    document.documentElement.dataset.desktopFrameless = "true";
  }
} catch {
  // ignore
}

// Lazy-load both roots so floating chat windows NEVER parse/execute the 1.1MB main App bundle!
const App = lazy(() => import("./App"));
const FloatingChatApp = lazy(
  () => import("./components/ai-workbench/FloatingChatApp")
);

function detectFloatingWindowMode(): {
  isFloating: boolean;
  windowId: string | null;
} {
  if (typeof window === "undefined") {
    return { isFloating: false, windowId: null };
  }
  const winAny = window as unknown as {
    __DOCRUN_FLOATING_WIN_ID__?: string;
    __DOCRUN_FLOATING_STANDBY__?: boolean;
    __TAURI_INTERNALS__?: {
      metadata?: { currentWindow?: { label?: string } };
    };
  };
  if (winAny.__DOCRUN_FLOATING_STANDBY__) {
    return { isFloating: true, windowId: null };
  }
  if (
    typeof winAny.__DOCRUN_FLOATING_WIN_ID__ === "string" &&
    winAny.__DOCRUN_FLOATING_WIN_ID__.trim()
  ) {
    return { isFloating: true, windowId: winAny.__DOCRUN_FLOATING_WIN_ID__.trim() };
  }
  const label = winAny.__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
  if (typeof label === "string" && label.startsWith("ai-float-")) {
    if (label.startsWith("ai-float-standby-")) {
      return { isFloating: true, windowId: null };
    }
    return { isFloating: true, windowId: label.slice("ai-float-".length) };
  }
  const queryId = new URLSearchParams(window.location.search).get("floatingWindow");
  if (queryId) {
    return { isFloating: true, windowId: queryId };
  }
  return { isFloating: false, windowId: null };
}

const floatingMode = detectFloatingWindowMode();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {floatingMode.isFloating ? (
        <Suspense
          fallback={
            floatingMode.windowId ? (
              <div className="flex h-screen w-screen items-center justify-center rounded-2xl border border-slate-700/80 bg-slate-950 text-xs text-slate-400">
                正在打开悬浮对话窗…
              </div>
            ) : (
              <div className="h-screen w-screen bg-transparent" />
            )
          }
        >
          <FloatingChatApp initialWindowId={floatingMode.windowId} />
        </Suspense>
      ) : (
        <Suspense
          fallback={
            <div className="flex h-screen w-screen items-center justify-center bg-slate-950 text-xs text-slate-400">
              正在启动 DocRun…
            </div>
          }
        >
          <App />
        </Suspense>
      )}
    </ErrorBoundary>
  </StrictMode>
);

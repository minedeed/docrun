import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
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

const FloatingChatApp = lazy(
  () => import("./components/ai-workbench/FloatingChatApp")
);

function detectFloatingWindowId(): string | null {
  if (typeof window === "undefined") return null;
  const winAny = window as unknown as {
    __DOCRUN_FLOATING_WIN_ID__?: string;
    __TAURI_INTERNALS__?: {
      metadata?: { currentWindow?: { label?: string } };
    };
  };
  if (
    typeof winAny.__DOCRUN_FLOATING_WIN_ID__ === "string" &&
    winAny.__DOCRUN_FLOATING_WIN_ID__.trim()
  ) {
    return winAny.__DOCRUN_FLOATING_WIN_ID__.trim();
  }
  const label = winAny.__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
  if (typeof label === "string" && label.startsWith("ai-float-")) {
    return label.slice("ai-float-".length);
  }
  return new URLSearchParams(window.location.search).get("floatingWindow");
}

const floatingWinId = detectFloatingWindowId();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {floatingWinId ? (
        <Suspense
          fallback={
            <div className="flex h-screen w-screen items-center justify-center bg-slate-950 text-xs text-slate-400">
              正在打开悬浮对话窗…
            </div>
          }
        >
          <FloatingChatApp windowId={floatingWinId} />
        </Suspense>
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>
);

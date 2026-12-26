import { invoke } from "@tauri-apps/api/core";
import type {
  AppStatus,
  VaultSnapshot,
  WebviewFetchResult,
} from "./sharedTypes";

export interface CompanionStatus {
  running: boolean;
  port: number;
  lan_url?: string | null;
  local_url?: string | null;
  token?: string | null;
  web_url?: string | null;
  web_available?: boolean;
}

export interface CompanionClientConfig {
  url: string;
  token: string;
}

const COMPANION_STORAGE_KEY = "docrun_companion_client_v1";

/** Detect whether the UI is running on a mobile OS (Android / iOS native WebView or mobile browser). */
let detectedBackendPlatform: string | null = null;

export function setDetectedBackendPlatform(platform: string | null): void {
  detectedBackendPlatform = platform;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isMobilePlatform(platformHint?: string | null): boolean {
  const hint = (platformHint ?? detectedBackendPlatform)?.toLowerCase();
  if (hint === "android" || hint === "ios") return true;
  if (hint === "linux" || hint === "macos" || hint === "windows") {
    if (isTauriRuntime()) return false;
  }
  if (typeof navigator === "undefined") return false;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) {
    return true;
  }
  if (typeof window !== "undefined") {
    const coarsePointer =
      window.matchMedia?.("(pointer: coarse)").matches ?? false;
    const noHover = window.matchMedia?.("(hover: none)").matches ?? false;
    if (coarsePointer && (noHover || navigator.maxTouchPoints > 0)) {
      return true;
    }
  }
  return false;
}

/** Auto-pair when a phone opens the LAN Companion QR link `http://<LAN>:<PORT>/?token=<TOKEN>`. */
function captureUrlPairingToken(): CompanionClientConfig | null {
  if (typeof window === "undefined" || isTauriRuntime()) return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token")?.trim();
    if (!token) return null;
    const cfg: CompanionClientConfig = {
      url: window.location.origin,
      token,
    };
    setCompanionClientConfig(cfg);
    params.delete("token");
    const nextSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", cleanUrl);
    return cfg;
  } catch {
    return null;
  }
}

export function getCompanionClientConfig(): CompanionClientConfig | null {
  const fromUrl = captureUrlPairingToken();
  if (fromUrl) return fromUrl;
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(COMPANION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CompanionClientConfig;
    if (parsed.url && parsed.token) return parsed;
    return null;
  } catch {
    return null;
  }
}

export async function companionApiFetch<T>(
  path: string,
  payload?: unknown
): Promise<T | null> {
  const cfg = getCompanionClientConfig();
  if (!cfg) return null;
  const base = cfg.url.replace(/\/+$/, "");
  const resp = await fetch(`${base}${path}`, {
    method: payload === undefined ? "GET" : "POST",
    headers: {
      "X-DocRun-Token": cfg.token,
      ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try {
      const errJson = (await resp.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await resp.json()) as T;
}

export function setCompanionClientConfig(
  cfg: CompanionClientConfig | null
): void {
  if (typeof localStorage === "undefined") return;
  if (!cfg) {
    localStorage.removeItem(COMPANION_STORAGE_KEY);
  } else {
    localStorage.setItem(COMPANION_STORAGE_KEY, JSON.stringify(cfg));
  }
}

export async function companionGetStatus(): Promise<CompanionStatus> {
  if (!isTauriRuntime()) {
    return { running: false, port: 17395 };
  }
  return invoke<CompanionStatus>("companion_status");
}

export async function companionStart(port?: number): Promise<CompanionStatus> {
  return invoke<CompanionStatus>("companion_start", { port: port ?? null });
}

export async function companionStop(): Promise<CompanionStatus> {
  return invoke<CompanionStatus>("companion_stop");
}

export async function companionTestConnection(
  url: string,
  token: string
): Promise<AppStatus> {
  const cleanUrl = url.replace(/\/+$/, "");
  const resp = await fetch(`${cleanUrl}/api/ping`, {
    headers: { "X-DocRun-Token": token },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
  }
  return (await resp.json()) as AppStatus;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// --- Browser Preview In-Memory Fallback Vault ---
export const MOCK_NOTES: Record<string, string> = {
  "Welcome.md": `# 欢迎使用 DocRun

DocRun 是一款 **本地优先** 的标准 Markdown 笔记与编程学习软件（\`docrun.ink\`）。

- 磁盘上保存 **100% 标准 GFM \`.md\` 文件**，不绑架用户数据。
- 点击右上角「渲染 / 源码」随时双向无损切换，输入 \`/\` 唤起快捷块菜单。
- 文档里的每一个代码块都可以按 \`Ctrl+Enter\` 直接在**本地隔离沙箱**中运行。

## Python 示例

\`\`\`python
for i in range(1, 4):
    print(f"Hello DocRun #{i}")
\`\`\`

## 学习任务清单

- [x] 本地沙箱引擎
- [x] 标准 Markdown 双模编辑器
- [x] 沉浸阅读空间、电子书架与 RSS 订阅联动
- [x] 全文检索、双链反链与 KaTeX / Mermaid

参考：[[Rust-入门练习]] · 数学公式 $E = mc^2$

$$
\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}
$$

\`\`\`mermaid
flowchart LR
    Read["阅读教程"] --> Run["沙箱试跑"]
    Run --> Note["双链笔记"]
\`\`\`

#DocRun #入门指南
`,
  "Rust-入门练习.md": `# Rust 入门练习

\`\`\`rust
fn main() {
    let sum: i32 = (1..=5).sum();
    println!("sum = {sum}");
}
\`\`\`

| 特性 | 说明 |
| --- | --- |
| 文件隔离 | 只读宿主机，仅临时工作区可写 |
| 网络隔离 | 默认断网，可按块放开 |
`,
};

export function buildMockSnapshot(): VaultSnapshot {
  return {
    root: "/mock/DocRunVault",
    name: "DocRunVault (预览)",
    entries: Object.keys(MOCK_NOTES)
      .sort()
      .map((rel) => ({
        rel_path: rel,
        title: rel.replace(/\.md$/i, ""),
        is_dir: false,
        children: [],
      })),
  };
}

// --- Android Native In-App Reader WebView Bridge ---

export interface AndroidPickedMediaItem {
  fileName: string;
  mimeType: string;
  isImage: boolean;
  cachePath: string;
  sizeBytes: number;
  origCachePath?: string;
  origSizeBytes?: number;
  origWidth?: number;
  origHeight?: number;
  stdCachePath?: string;
  stdSizeBytes?: number;
  stdWidth?: number;
  stdHeight?: number;
  previewDataUrl?: string;
}

export interface AndroidMediaCallResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  text?: string;
  item?: AndroidPickedMediaItem;
  items?: AndroidPickedMediaItem[];
}

export interface DocRunAndroidNativeBridge {
  isEinkEdition?: () => boolean;
  setVolumePagingEnabled?: (enabled: boolean) => void;
  setImmersiveFullscreen?: (enabled: boolean) => void;
  installApk?: (filePath: string) => boolean;
  consumePendingIntent?: () => string;
  openExternalUrl?: (url: string) => void;
  baiduOpenOAuth?: (authUrl: string) => void;
  readerOpenWebview?: (url: string) => void;
  readerWebviewFetch?: (requestId: string, url: string) => void;
  readerWebviewCapture?: (requestId: string) => void;
  hasCamera?: () => boolean;
  capturePhoto?: (requestId: string) => void;
  scanQrCode?: (requestId: string) => void;
  pickPhotos?: (requestId: string) => void;
  pickAttachments?: (requestId: string) => void;
  openAttachment?: (
    absPath: string,
    mimeType: string,
    shareOnly: boolean
  ) => boolean;
}

export type AndroidIncomingIntent =
  | { type: "open_file"; fileName: string; content: string }
  | { type: "open_ebook"; fileName: string; cachePath: string }
  | { type: "open_url"; url: string; title?: string }
  | { type: "share_text"; title?: string; text: string }
  | { type: "share_images"; items: AndroidPickedMediaItem[] }
  | { type: "remote_pair"; url: string };

export const pendingAndroidReaderCalls = new Map<
  string,
  (result: WebviewFetchResult) => void
>();
const pendingAndroidMediaCalls = new Map<
  string,
  (result: AndroidMediaCallResult) => void
>();
let androidMediaReqSeq = 0;
const androidReaderPushListeners = new Set<
  (result: WebviewFetchResult) => void
>();
const androidIntentListeners = new Set<
  (intent: AndroidIncomingIntent) => void
>();
export const androidBaiduOAuthListeners = new Set<
  (payload: { url: string }) => void
>();
const androidHardwarePageTurnListeners = new Set<(delta: -1 | 1) => void>();
let androidReaderBridgeWired = false;

export function getAndroidNativeBridge(): DocRunAndroidNativeBridge | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    DocRunAndroid?: DocRunAndroidNativeBridge;
    __docrunResolveAndroidReader?: (
      reqId: string,
      res: WebviewFetchResult
    ) => void;
    __docrunResolveAndroidMedia?: (
      reqId: string,
      res: AndroidMediaCallResult
    ) => void;
    __docrunPushAndroidReader?: (res: WebviewFetchResult) => void;
    __docrunAndroidIntent?: (intent: AndroidIncomingIntent) => void;
    __docrunBaiduOAuth?: (payload: { url: string }) => void;
    __docrunHardwarePageTurn?: (delta: number) => void;
  };
  if (!androidReaderBridgeWired && w.DocRunAndroid) {
    androidReaderBridgeWired = true;
    w.__docrunResolveAndroidReader = (reqId, res) => {
      const resolver = pendingAndroidReaderCalls.get(reqId);
      if (resolver) {
        pendingAndroidReaderCalls.delete(reqId);
        resolver(res);
      }
    };
    w.__docrunResolveAndroidMedia = (reqId, res) => {
      const resolver = pendingAndroidMediaCalls.get(reqId);
      if (resolver) {
        pendingAndroidMediaCalls.delete(reqId);
        resolver(res);
      }
    };
    w.__docrunPushAndroidReader = (res) => {
      for (const listener of androidReaderPushListeners) {
        listener(res);
      }
    };
    w.__docrunAndroidIntent = (intent) => {
      for (const listener of androidIntentListeners) {
        listener(intent);
      }
    };
    w.__docrunBaiduOAuth = (payload) => {
      for (const listener of androidBaiduOAuthListeners) {
        listener(payload);
      }
    };
    w.__docrunHardwarePageTurn = (delta) => {
      const dir: -1 | 1 = delta < 0 ? -1 : 1;
      for (const listener of androidHardwarePageTurnListeners) {
        listener(dir);
      }
    };
  }
  return w.DocRunAndroid ?? null;
}

export function onAndroidHardwarePageTurn(
  handler: (delta: -1 | 1) => void
): () => void {
  const bridge = getAndroidNativeBridge();
  androidHardwarePageTurnListeners.add(handler);
  try {
    bridge?.setVolumePagingEnabled?.(true);
  } catch {
    // ignore
  }
  return () => {
    androidHardwarePageTurnListeners.delete(handler);
    if (androidHardwarePageTurnListeners.size === 0) {
      try {
        bridge?.setVolumePagingEnabled?.(false);
      } catch {
        // ignore
      }
    }
  };
}

export function setAndroidImmersiveFullscreen(enabled: boolean): void {
  getAndroidNativeBridge()?.setImmersiveFullscreen?.(enabled);
}

export function consumeAndroidPendingIntent(): AndroidIncomingIntent | null {
  const bridge = getAndroidNativeBridge();
  if (!bridge?.consumePendingIntent) return null;
  try {
    const raw = bridge.consumePendingIntent();
    if (!raw) return null;
    return JSON.parse(raw) as AndroidIncomingIntent;
  } catch {
    return null;
  }
}

export function onAndroidIntent(
  handler: (intent: AndroidIncomingIntent) => void
): () => void {
  getAndroidNativeBridge();
  androidIntentListeners.add(handler);
  return () => {
    androidIntentListeners.delete(handler);
  };
}

export function onAndroidReaderPush(
  handler: (result: WebviewFetchResult) => void
): () => void {
  getAndroidNativeBridge();
  androidReaderPushListeners.add(handler);
  return () => {
    androidReaderPushListeners.delete(handler);
  };
}

export function hasAndroidNativeCamera(): boolean {
  const bridge = getAndroidNativeBridge();
  if (!bridge?.hasCamera) return false;
  try {
    return Boolean(bridge.hasCamera());
  } catch {
    return false;
  }
}

function invokeAndroidMediaBridge(
  invoker: (bridge: DocRunAndroidNativeBridge, reqId: string) => boolean
): Promise<AndroidMediaCallResult> {
  const bridge = getAndroidNativeBridge();
  if (!bridge) {
    return Promise.resolve({
      ok: false,
      cancelled: false,
      error: "当前环境不支持 Android 原生媒体桥接",
    });
  }
  const reqId = `media_${Date.now()}_${++androidMediaReqSeq}`;
  return new Promise<AndroidMediaCallResult>((resolve) => {
    pendingAndroidMediaCalls.set(reqId, resolve);
    try {
      const started = invoker(bridge, reqId);
      if (!started) {
        pendingAndroidMediaCalls.delete(reqId);
        resolve({
          ok: false,
          cancelled: false,
          error: "当前版本未启用该原生能力",
        });
      }
    } catch (err) {
      pendingAndroidMediaCalls.delete(reqId);
      resolve({
        ok: false,
        cancelled: false,
        error: String(err),
      });
    }
  });
}

export function androidCapturePhoto(): Promise<AndroidMediaCallResult> {
  return invokeAndroidMediaBridge((bridge, reqId) => {
    if (!bridge.capturePhoto) return false;
    bridge.capturePhoto(reqId);
    return true;
  });
}

export function androidScanQrCode(): Promise<AndroidMediaCallResult> {
  return invokeAndroidMediaBridge((bridge, reqId) => {
    if (!bridge.scanQrCode) return false;
    bridge.scanQrCode(reqId);
    return true;
  });
}

export function androidPickPhotos(): Promise<AndroidMediaCallResult> {
  return invokeAndroidMediaBridge((bridge, reqId) => {
    if (!bridge.pickPhotos) return false;
    bridge.pickPhotos(reqId);
    return true;
  });
}

export function androidPickAttachments(): Promise<AndroidMediaCallResult> {
  return invokeAndroidMediaBridge((bridge, reqId) => {
    if (!bridge.pickAttachments) return false;
    bridge.pickAttachments(reqId);
    return true;
  });
}

export function androidOpenAttachment(
  absPath: string,
  mimeType: string,
  shareOnly = false
): boolean {
  const bridge = getAndroidNativeBridge();
  if (!bridge?.openAttachment) return false;
  try {
    return Boolean(bridge.openAttachment(absPath, mimeType, shareOnly));
  } catch {
    return false;
  }
}

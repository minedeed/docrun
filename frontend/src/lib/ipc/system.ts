import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  getAndroidNativeBridge,
  isMobilePlatform,
  isTauriRuntime,
} from "./transport";

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  const androidBridge = getAndroidNativeBridge();
  if (androidBridge?.openExternalUrl) {
    androidBridge.openExternalUrl(trimmed);
    return;
  }
  if (!isTauriRuntime()) {
    window.open(trimmed, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_external_url", { url: trimmed });
}

export interface SystemFontInfo {
  family: string;
  monospace: boolean;
  cjk: boolean;
}

export async function listSystemFonts(): Promise<SystemFontInfo[]> {
  if (isTauriRuntime()) {
    return invoke<SystemFontInfo[]>("list_system_fonts");
  }
  // Browser fallback using Chromium Local Font Access API if available
  const win = window as unknown as {
    queryLocalFonts?: () => Promise<{ family: string }[]>;
  };
  if (typeof win.queryLocalFonts === "function") {
    try {
      const fonts = await win.queryLocalFonts();
      const seen = new Set<string>();
      const out: SystemFontInfo[] = [];
      for (const f of fonts) {
        const fam = f.family?.trim();
        if (!fam || seen.has(fam.toLowerCase())) continue;
        seen.add(fam.toLowerCase());
        const lower = fam.toLowerCase();
        out.push({
          family: fam,
          monospace: /mono|code|consolas|courier|menlo|iosevka|hack/.test(lower),
          cjk: /cjk|sc|cn|song|hei|kai|ming|pingfang|yahei|misans|harmony|wenkai|sarasa|[\u4e00-\u9fff]/.test(
            lower
          ),
        });
      }
      return out.sort((a, b) => a.family.localeCompare(b.family));
    } catch {
      return [];
    }
  }
  return [];
}

// --- Application Update Check & Auto-Download ---

export interface AppUpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at: string;
  asset_name: string | null;
  asset_url: string | null;
  asset_size: number;
  expected_sha256?: string | null;
}

export interface AppUpdateProgress {
  downloaded: number;
  total: number;
  percent: number;
}

export interface AppUpdateDownloadResult {
  saved_path: string;
  file_name: string;
  byte_size: number;
  sha256?: string;
  verified?: boolean;
}

export async function toggleWindowMaximize(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("toggle_window_maximize");
}

export async function setWindowBackgroundColor(hex: string): Promise<void> {
  if (!isTauriRuntime() || isMobilePlatform()) return;
  try {
    await invoke("set_window_background_color", { hex });
  } catch {
    // Ignore on older backends or unsupported platforms
  }
}

export async function appCheckUpdate(
  edition: "standard" | "eink",
  mirrorUrl?: string
): Promise<AppUpdateInfo> {
  if (!isTauriRuntime()) {
    const resp = await fetch(
      "https://api.github.com/repos/minedeed/docrun/releases/latest",
      { headers: { Accept: "application/vnd.github+json" } }
    );
    if (!resp.ok) {
      throw new Error(`检查更新失败 (HTTP ${resp.status})`);
    }
    const data = (await resp.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      published_at?: string;
    };
    const latest = (data.tag_name ?? "0.1.0").replace(/^v/i, "");
    return {
      current_version: "0.1.0",
      latest_version: latest,
      has_update: latest !== "0.1.0",
      release_name: data.name || data.tag_name || latest,
      release_notes: data.body || "",
      release_url: data.html_url || "https://github.com/minedeed/docrun/releases",
      published_at: data.published_at || "",
      asset_name: null,
      asset_url: null,
      asset_size: 0,
      expected_sha256: null,
    };
  }
  return invoke<AppUpdateInfo>("app_check_update", {
    edition,
    mirrorUrl: mirrorUrl?.trim() ? mirrorUrl.trim() : null,
  });
}

export async function appDownloadUpdate(
  downloadUrl: string,
  fileName: string,
  expectedSha256?: string | null,
  mirrorUrl?: string
): Promise<AppUpdateDownloadResult> {
  if (!isTauriRuntime()) {
    window.open(downloadUrl, "_blank", "noopener,noreferrer");
    return { saved_path: "", file_name: fileName, byte_size: 0 };
  }
  return invoke<AppUpdateDownloadResult>("app_download_update", {
    downloadUrl,
    fileName,
    expectedSha256: expectedSha256?.trim() ? expectedSha256.trim() : null,
    mirrorUrl: mirrorUrl?.trim() ? mirrorUrl.trim() : null,
  });
}

export interface AppUpdateInstallResult {
  installed: boolean;
  needs_restart: boolean;
  message: string;
}

export async function appInstallDownloadedUpdate(
  savedPath: string
): Promise<AppUpdateInstallResult> {
  const bridge = getAndroidNativeBridge();
  if (bridge?.installApk) {
    const ok = await bridge.installApk(savedPath);
    return {
      installed: ok,
      needs_restart: false,
      message: ok ? "已拉起安卓系统安装界面。" : "无法拉起系统安装器。",
    };
  }
  if (!isTauriRuntime()) {
    return {
      installed: false,
      needs_restart: false,
      message: "请在下载目录手动运行安装包。",
    };
  }
  return invoke<AppUpdateInstallResult>("app_open_downloaded_update", {
    path: savedPath,
  });
}

export async function appQuit(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("app_quit");
}

export async function appRelaunch(): Promise<void> {
  if (!isTauriRuntime()) {
    window.location.reload();
    return;
  }
  await invoke("app_relaunch");
}

export async function onAppUpdateProgress(
  handler: (progress: AppUpdateProgress) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<AppUpdateProgress>("app://update-progress", (e) => {
    handler(e.payload);
  });
}

// ============================================================================
// App-Local Encrypted Credential Store
// ============================================================================

export async function secureStoreGet(key: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>("secure_store_get", { key });
}

export async function secureStoreSet(
  key: string,
  value: string | null
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("secure_store_set", { key, value });
}

export async function secureStoreGetAll(): Promise<Record<string, string>> {
  if (!isTauriRuntime()) return {};
  return invoke<Record<string, string>>("secure_store_get_all");
}

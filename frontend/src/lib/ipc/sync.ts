import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  androidBaiduOAuthListeners,
  getAndroidNativeBridge,
  isTauriRuntime,
} from "./transport";

export type SyncConflictStrategy = "newest_wins" | "keep_conflict";

export interface WebDavConfig {
  endpoint_url: string;
  username: string;
  password: string;
  remote_root: string;
  sync_ebook_files?: boolean;
  conflict_strategy?: SyncConflictStrategy;
  auto_clean_orphans?: boolean;
  e2ee_passphrase?: string;
}

export interface WebDavTestResult {
  ok: boolean;
  status_code: number;
  message: string;
}

export interface WebDavSyncReport {
  ok: boolean;
  uploaded: number;
  downloaded: number;
  deleted_local?: number;
  deleted_remote?: number;
  orphan_detected?: number;
  orphan_cleaned?: number;
  conflicts: number;
  skipped: number;
  summary: string;
  details: string[];
}

export interface S3BackupConfig {
  endpoint_url: string;
  region: string;
  bucket: string;
  access_key_id: string;
  secret_access_key: string;
  prefix: string;
  force_path_style: boolean;
  sync_ebook_files: boolean;
  conflict_strategy?: SyncConflictStrategy;
  auto_clean_orphans?: boolean;
  e2ee_passphrase?: string;
}

export interface S3TestResult {
  ok: boolean;
  status_code: number;
  message: string;
}

export interface S3BackupReport {
  ok: boolean;
  uploaded: number;
  skipped: number;
  summary: string;
  details: string[];
}

export interface S3SyncReport {
  ok: boolean;
  uploaded: number;
  downloaded: number;
  deleted_local?: number;
  deleted_remote?: number;
  orphan_detected?: number;
  orphan_cleaned?: number;
  conflicts: number;
  skipped: number;
  summary: string;
  details: string[];
}

export interface BaiduPanBuiltinDefaults {
  has_builtin_app: boolean;
  has_builtin_secret: boolean;
  app_key: string;
  app_name: string;
  default_remote_root: string;
}

export interface BaiduPanConfig {
  oauth_relay_url?: string;
  app_key: string;
  secret_key: string;
  access_token: string;
  refresh_token: string;
  expires_at_unix: number;
  remote_root: string;
  sync_ebook_files: boolean;
  conflict_strategy?: SyncConflictStrategy;
  auto_clean_orphans?: boolean;
  e2ee_passphrase?: string;
}

export interface BaiduDeviceCodeResult {
  device_code: string;
  user_code: string;
  verification_url: string;
  qrcode_url: string;
  qr_content: string;
  expires_in: number;
  interval: number;
}

export interface BaiduDeviceTokenPollResult {
  status: "pending" | "authorized" | "expired" | "denied" | "error";
  token?: BaiduPanTokenResult | null;
  user?: BaiduPanUserInfo | null;
  message: string;
}

export interface BaiduOAuthSuccessEvent {
  mode: "relay" | "code" | "implicit";
  token: BaiduPanTokenResult;
  user?: BaiduPanUserInfo | null;
  app_name?: string | null;
  oauth_relay_url?: string | null;
}

export interface BaiduPanTokenResult {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at_unix: number;
  scope: string;
}

export interface BaiduPanUserInfo {
  ok: boolean;
  baidu_name: string;
  netdisk_name: string;
  vip_type: number;
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
  message: string;
  refreshed_token?: BaiduPanTokenResult | null;
}

export interface BaiduPanSyncReport {
  ok: boolean;
  uploaded: number;
  downloaded: number;
  deleted_local?: number;
  deleted_remote?: number;
  orphan_detected?: number;
  orphan_cleaned?: number;
  conflicts: number;
  skipped: number;
  summary: string;
  details: string[];
  refreshed_token?: BaiduPanTokenResult | null;
}

export async function vaultWebdavTest(
  config: WebDavConfig
): Promise<WebDavTestResult> {
  if (!isTauriRuntime()) {
    throw new Error("WebDAV 同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<WebDavTestResult>("vault_webdav_test", { config });
}

export async function vaultWebdavSync(
  config: WebDavConfig
): Promise<WebDavSyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("WebDAV 同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<WebDavSyncReport>("vault_webdav_sync", { config });
}

export async function vaultWebdavBackup(
  config: WebDavConfig,
  backupRoot: string,
  timestampedSubfolder = false
): Promise<WebDavSyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("WebDAV 云备份仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<WebDavSyncReport>("vault_webdav_backup", {
    config,
    backupRoot,
    timestampedSubfolder,
  });
}

export async function vaultS3Test(
  config: S3BackupConfig
): Promise<S3TestResult> {
  if (!isTauriRuntime()) {
    throw new Error("S3 对象存储备份仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<S3TestResult>("vault_s3_test", { config });
}

export async function vaultS3Sync(
  config: S3BackupConfig,
  syncPrefix = "DocRunVault"
): Promise<S3SyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("S3 对象存储同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<S3SyncReport>("vault_s3_sync", {
    config,
    syncPrefix,
  });
}

export async function vaultS3Backup(
  config: S3BackupConfig,
  timestampedSubfolder = false
): Promise<S3BackupReport> {
  if (!isTauriRuntime()) {
    throw new Error("S3 对象存储备份仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<S3BackupReport>("vault_s3_backup", {
    config,
    timestampedSubfolder,
  });
}

export async function vaultBaiduBuiltinDefaults(): Promise<BaiduPanBuiltinDefaults> {
  if (!isTauriRuntime()) {
    return {
      has_builtin_app: false,
      has_builtin_secret: false,
      app_key: "",
      app_name: "",
      default_remote_root: "/apps/DocRun/Vault",
    };
  }
  return invoke<BaiduPanBuiltinDefaults>("vault_baidu_builtin_defaults");
}

export async function vaultBaiduAuthUrl(
  appKey: string,
  useImplicit = false
): Promise<string> {
  if (!isTauriRuntime()) {
    const key = appKey.trim();
    if (!key) throw new Error("请先填写 AppKey");
    if (useImplicit) {
      return `https://openapi.baidu.com/oauth/2.0/authorize?response_type=token&client_id=${encodeURIComponent(key)}&redirect_uri=oob&scope=basic,netdisk&display=popup`;
    }
    return `https://openapi.baidu.com/oauth/2.0/authorize?response_type=code&client_id=${encodeURIComponent(key)}&redirect_uri=oob&scope=basic,netdisk&display=popup&qrcode=1`;
  }
  return invoke<string>("vault_baidu_auth_url", { appKey, useImplicit });
}

export async function vaultBaiduDeviceCode(
  appKey: string
): Promise<BaiduDeviceCodeResult> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘设备码授权仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduDeviceCodeResult>("vault_baidu_device_code", { appKey });
}

export async function vaultBaiduDeviceToken(params: {
  appKey: string;
  secretKey: string;
  deviceCode: string;
}): Promise<BaiduDeviceTokenPollResult> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘设备码轮询仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduDeviceTokenPollResult>("vault_baidu_device_token", {
    appKey: params.appKey,
    secretKey: params.secretKey,
    deviceCode: params.deviceCode,
  });
}

export async function vaultBaiduRelayLogin(
  relayUrl?: string
): Promise<{ platform: "desktop" | "android"; startUrl: string }> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘登录与同步仅在原生客户端（桌面端/安卓端）可用");
  }
  const startUrl = await invoke<string>("vault_baidu_relay_login", {
    relayUrl: relayUrl?.trim() || null,
  });
  const androidBridge = getAndroidNativeBridge();
  if (androidBridge?.baiduOpenOAuth) {
    androidBridge.baiduOpenOAuth(startUrl);
    return { platform: "android", startUrl };
  }
  return { platform: "desktop", startUrl };
}

export async function vaultBaiduOAuthWindowLogin(params: {
  appKey: string;
  secretKey: string;
}): Promise<{ platform: "desktop" | "android"; mode: "code" | "implicit" }> {
  const androidBridge = getAndroidNativeBridge();
  const useImplicit = !params.secretKey.trim();
  if (androidBridge?.baiduOpenOAuth) {
    const authUrl = await vaultBaiduAuthUrl(params.appKey, useImplicit);
    androidBridge.baiduOpenOAuth(authUrl);
    return { platform: "android", mode: useImplicit ? "implicit" : "code" };
  }
  if (!isTauriRuntime()) {
    throw new Error("百度网盘窗口授权仅在原生客户端（桌面端/安卓端）可用");
  }
  const mode = await invoke<string>("vault_baidu_oauth_window_login", {
    appKey: params.appKey,
    secretKey: params.secretKey,
  });
  return {
    platform: "desktop",
    mode: mode === "implicit" ? "implicit" : "code",
  };
}

export async function vaultBaiduCompleteOAuthCallback(params: {
  callbackUrl: string;
  appKey: string;
  secretKey: string;
  relayUrl?: string;
}): Promise<BaiduOAuthSuccessEvent> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘授权仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduOAuthSuccessEvent>("vault_baidu_complete_oauth_callback", {
    callbackUrl: params.callbackUrl,
    appKey: params.appKey,
    secretKey: params.secretKey,
    relayUrl: params.relayUrl?.trim() || null,
  });
}

export function onBaiduOAuthResult(handlers: {
  onSuccess: (event: BaiduOAuthSuccessEvent) => void;
  onAndroidCallbackUrl?: (url: string) => void;
  onError?: (err: string) => void;
}): () => void {
  getAndroidNativeBridge();
  const androidListener = (payload: { url: string }) => {
    if (payload?.url && handlers.onAndroidCallbackUrl) {
      handlers.onAndroidCallbackUrl(payload.url);
    }
  };
  androidBaiduOAuthListeners.add(androidListener);

  let unlistenSuccess: (() => void) | null = null;
  let unlistenError: (() => void) | null = null;
  let disposed = false;

  if (isTauriRuntime()) {
    void listen<BaiduOAuthSuccessEvent>("baidu-pan://oauth-success", (ev) => {
      if (!disposed && ev.payload?.token?.access_token) {
        handlers.onSuccess(ev.payload);
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenSuccess = unlisten;
    });

    void listen<string>("baidu-pan://oauth-error", (ev) => {
      if (!disposed && ev.payload && handlers.onError) {
        handlers.onError(ev.payload);
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenError = unlisten;
    });
  }

  return () => {
    disposed = true;
    androidBaiduOAuthListeners.delete(androidListener);
    if (unlistenSuccess) {
      unlistenSuccess();
      unlistenSuccess = null;
    }
    if (unlistenError) {
      unlistenError();
      unlistenError = null;
    }
  };
}

export async function vaultBaiduExchangeCode(params: {
  appKey: string;
  secretKey: string;
  code: string;
}): Promise<BaiduPanTokenResult> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘授权仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanTokenResult>("vault_baidu_exchange_code", {
    appKey: params.appKey,
    secretKey: params.secretKey,
    code: params.code,
  });
}

export async function vaultBaiduRefreshToken(params: {
  appKey: string;
  secretKey: string;
  refreshToken: string;
}): Promise<BaiduPanTokenResult> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanTokenResult>("vault_baidu_refresh_token", {
    appKey: params.appKey,
    secretKey: params.secretKey,
    refreshToken: params.refreshToken,
  });
}

export async function vaultBaiduTest(
  config: BaiduPanConfig
): Promise<BaiduPanUserInfo> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanUserInfo>("vault_baidu_test", { config });
}

export async function vaultBaiduSync(
  config: BaiduPanConfig
): Promise<BaiduPanSyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanSyncReport>("vault_baidu_sync", { config });
}

export async function vaultBaiduBackup(
  config: BaiduPanConfig,
  backupRoot: string,
  timestampedSubfolder = false
): Promise<BaiduPanSyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘云备份仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanSyncReport>("vault_baidu_backup", {
    config,
    backupRoot,
    timestampedSubfolder,
  });
}

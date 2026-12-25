import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isTauriRuntime,
  loadVaultAssetBlobUrl,
  onBaiduOAuthResult,
  openExternalUrl,
  vaultBaiduAuthUrl,
  vaultBaiduBackup,
  vaultBaiduBuiltinDefaults,
  vaultBaiduCompleteOAuthCallback,
  vaultBaiduDeviceCode,
  vaultBaiduDeviceToken,
  vaultBaiduExchangeCode,
  vaultBaiduOAuthWindowLogin,
  vaultBaiduRelayLogin,
  vaultBaiduSync,
  vaultBaiduTest,
  vaultCleanOrphanAssets,
  vaultCreateBackup,
  vaultDeleteBackup,
  vaultFindOrphanAssets,
  vaultGitInit,
  vaultGitSetRemote,
  vaultGitStatus,
  vaultGitSync,
  vaultListBackups,
  vaultRestoreBackup,
  vaultS3Backup,
  vaultS3Sync,
  vaultS3Test,
  vaultWebdavBackup,
  vaultWebdavSync,
  vaultWebdavTest,
  type BackupSnapshot,
  type BaiduDeviceCodeResult,
  type BaiduPanBuiltinDefaults,
  type BaiduPanConfig,
  type BaiduPanUserInfo,
  type GitVaultStatus,
  type OrphanAssetInfo,
  type S3BackupConfig,
  type WebDavConfig,
} from "../../lib/ipc";
import { exportVaultBundleHtml } from "../../lib/exporter";
import { generateQrMatrix } from "../../lib/qrcode";
import { getCachedSecret, saveSecret, SECRET_KEYS } from "../../lib/secureStore";
import type { BackupTargetId } from "../../lib/settings";
import { useDocRunStore } from "../../store/docrunStore";
import { formatBytes, type SettingsTab } from "./SettingsPrimitives";

const WEBDAV_STORAGE_KEY = "docrun_webdav_config_v1";
const BAIDU_PAN_STORAGE_KEY = "docrun_baidu_pan_config_v1";
const S3_BACKUP_STORAGE_KEY = "docrun_s3_backup_config_v1";

function loadSavedS3BackupConfig(): S3BackupConfig {
  const defaults: S3BackupConfig = {
    endpoint_url: "",
    region: "auto",
    bucket: "",
    access_key_id: "",
    secret_access_key: "",
    prefix: "DocRunBackups",
    force_path_style: true,
    sync_ebook_files: false,
  };
  if (typeof localStorage === "undefined") return defaults;
  try {
    const raw = localStorage.getItem(S3_BACKUP_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<S3BackupConfig>;
    return {
      ...defaults,
      ...parsed,
      secret_access_key:
        getCachedSecret(SECRET_KEYS.S3_SECRET_KEY) ||
        parsed.secret_access_key ||
        "",
      region: parsed.region?.trim() || "auto",
      prefix: parsed.prefix ?? "DocRunBackups",
      force_path_style:
        typeof parsed.force_path_style === "boolean"
          ? parsed.force_path_style
          : true,
      sync_ebook_files: Boolean(parsed.sync_ebook_files),
    };
  } catch {
    return defaults;
  }
}

const DEFAULT_BAIDU_RELAY_URL = "https://docrun.ink/oauth/baidu";

function loadSavedBaiduPanConfig(): BaiduPanConfig {
  const defaults: BaiduPanConfig = {
    oauth_relay_url: DEFAULT_BAIDU_RELAY_URL,
    app_key: "",
    secret_key: "",
    access_token: "",
    refresh_token: "",
    expires_at_unix: 0,
    remote_root: "/apps/docrun/Vault",
    sync_ebook_files: false,
  };
  if (typeof localStorage === "undefined") return defaults;
  try {
    const raw = localStorage.getItem(BAIDU_PAN_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<BaiduPanConfig>;
    return {
      ...defaults,
      ...parsed,
      secret_key:
        getCachedSecret(SECRET_KEYS.BAIDU_SECRET_KEY) || parsed.secret_key || "",
      access_token:
        getCachedSecret(SECRET_KEYS.BAIDU_ACCESS_TOKEN) ||
        parsed.access_token ||
        "",
      refresh_token:
        getCachedSecret(SECRET_KEYS.BAIDU_REFRESH_TOKEN) ||
        parsed.refresh_token ||
        "",
      oauth_relay_url: parsed.oauth_relay_url ?? DEFAULT_BAIDU_RELAY_URL,
      remote_root: parsed.remote_root?.trim() || "/apps/docrun/Vault",
    };
  } catch {
    return defaults;
  }
}

function loadSavedWebDavConfig(): WebDavConfig {
  if (typeof localStorage === "undefined") {
    return { endpoint_url: "", username: "", password: "", remote_root: "DocRunVault" };
  }
  try {
    const raw = localStorage.getItem(WEBDAV_STORAGE_KEY);
    if (!raw) {
      return { endpoint_url: "", username: "", password: "", remote_root: "DocRunVault" };
    }
    const parsed = JSON.parse(raw) as Partial<WebDavConfig>;
    return {
      endpoint_url: parsed.endpoint_url ?? "",
      username: parsed.username ?? "",
      password:
        getCachedSecret(SECRET_KEYS.WEBDAV_PASSWORD) || parsed.password || "",
      remote_root: parsed.remote_root ?? "DocRunVault",
    };
  } catch {
    return { endpoint_url: "", username: "", password: "", remote_root: "DocRunVault" };
  }
}

export function useSyncBackupState(params: {
  open: boolean;
  tab: SettingsTab;
  autoScanOrphansNonce: number;
  onBeforeSync?: () => Promise<void>;
  onTriggerCloudSync?: () => Promise<void>;
  onVaultRestored: () => Promise<void>;
  onShowToast: (msg: string) => void;
}) {
  const {
    open,
    tab,
    autoScanOrphansNonce,
    onBeforeSync,
    onTriggerCloudSync,
    onVaultRestored,
    onShowToast,
  } = params;
  const { settings, updateSettings, vault } = useDocRunStore();


  // Backups & Git state
  const [backups, setBackups] = useState<BackupSnapshot[]>([]);
  const [backupLabel, setBackupLabel] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [multiBackupBusy, setMultiBackupBusy] = useState(false);
  const [multiBackupLog, setMultiBackupLog] = useState<string | null>(null);

  const [gitStatus, setGitStatus] = useState<GitVaultStatus | null>(null);
  const [gitCommitMsg, setGitCommitMsg] = useState("docs: sync notes from DocRun");
  const [gitRemoteDraft, setGitRemoteDraft] = useState("");
  const [gitBusy, setGitBusy] = useState(false);
  const [gitLog, setGitLog] = useState<string | null>(null);

  // WebDAV state
  const [webdavConfig, setWebdavConfig] = useState<WebDavConfig>(loadSavedWebDavConfig);
  const [e2eePassphrase, setE2eePassphrase] = useState<string>(() =>
    getCachedSecret(SECRET_KEYS.SYNC_E2EE_PASSPHRASE)
  );
  const [webdavBusy, setWebdavBusy] = useState(false);
  const [webdavLog, setWebdavLog] = useState<string | null>(null);

  // S3-compatible object storage backup state (Cloudflare R2 / AWS S3 / OSS / COS / MinIO)
  const [s3Config, setS3Config] = useState<S3BackupConfig>(loadSavedS3BackupConfig);
  const [s3Busy, setS3Busy] = useState(false);
  const [s3Log, setS3Log] = useState<string | null>(null);

  // Baidu Netdisk (百度网盘) Official Open Platform SDK state
  const [baiduConfig, setBaiduConfig] = useState<BaiduPanConfig>(loadSavedBaiduPanConfig);
  const [baiduDefaults, setBaiduDefaults] = useState<BaiduPanBuiltinDefaults | null>(null);
  const [baiduAuthCode, setBaiduAuthCode] = useState("");
  const [baiduUser, setBaiduUser] = useState<BaiduPanUserInfo | null>(null);
  const [baiduBusy, setBaiduBusy] = useState(false);
  const [baiduLog, setBaiduLog] = useState<string | null>(null);
  const [baiduDeviceCode, setBaiduDeviceCode] = useState<BaiduDeviceCodeResult | null>(null);
  const [baiduDeviceRemain, setBaiduDeviceRemain] = useState(0);
  const [baiduShowManualCode, setBaiduShowManualCode] = useState(false);
  const [baiduShowCustomApp, setBaiduShowCustomApp] = useState(false);
  const [baiduEditCreds, setBaiduEditCreds] = useState(false);

  // Orphan assets cleanup & batch export state
  const [orphanAssets, setOrphanAssets] = useState<OrphanAssetInfo[] | null>(null);
  const [orphanBusy, setOrphanBusy] = useState(false);
  const [orphanSelected, setOrphanSelected] = useState<Set<string>>(new Set());
  const [orphanConfirmMode, setOrphanConfirmMode] = useState<
    null | "local" | "sync"
  >(null);
  const [orphanThumbs, setOrphanThumbs] = useState<Record<string, string>>({});
  const orphanThumbsRef = useRef<Record<string, string>>({});
  const lastAutoScanNonceRef = useRef(0);
  const [bundleExportBusy, setBundleExportBusy] = useState(false);

  // Custom runner state moved to SandboxTab


  const refreshSyncInfo = useCallback(async () => {
    try {
      const [b, g] = await Promise.all([vaultListBackups(), vaultGitStatus()]);
      setBackups(b);
      setGitStatus(g);
    } catch {
      // ignore before vault loads
    }
  }, []);

  useEffect(() => {
    if (open && (tab === "sync" || tab === "backup")) {
      void refreshSyncInfo();
    }
  }, [open, tab, refreshSyncInfo]);

  const updateWebdavField = (patch: Partial<WebDavConfig>) => {
    if (patch.password !== undefined) {
      void saveSecret(SECRET_KEYS.WEBDAV_PASSWORD, patch.password);
    }
    setWebdavConfig((prev) => {
      const next = { ...prev, ...patch };
      if (typeof localStorage !== "undefined") {
        try {
          const toPersist = isTauriRuntime() ? { ...next, password: "" } : next;
          localStorage.setItem(WEBDAV_STORAGE_KEY, JSON.stringify(toPersist));
        } catch {
          // ignore
        }
      }
      return next;
    });
  };

  const updateS3Field = (patch: Partial<S3BackupConfig>) => {
    if (patch.secret_access_key !== undefined) {
      void saveSecret(SECRET_KEYS.S3_SECRET_KEY, patch.secret_access_key);
    }
    setS3Config((prev) => {
      const next = { ...prev, ...patch };
      if (typeof localStorage !== "undefined") {
        try {
          const toPersist = isTauriRuntime()
            ? { ...next, secret_access_key: "" }
            : next;
          localStorage.setItem(S3_BACKUP_STORAGE_KEY, JSON.stringify(toPersist));
        } catch {
          // ignore
        }
      }
      return next;
    });
  };

  const isS3Configured = Boolean(
    s3Config.endpoint_url.trim() &&
      s3Config.bucket.trim() &&
      s3Config.access_key_id.trim() &&
      s3Config.secret_access_key.trim()
  );

  const handleS3Test = async () => {
    setS3Busy(true);
    setS3Log(null);
    try {
      const res = await vaultS3Test(s3Config);
      setS3Log(res.message);
      onShowToast(res.message);
    } catch (err) {
      setS3Log(String(err));
    } finally {
      setS3Busy(false);
    }
  };

  const handleS3Sync = async () => {
    setS3Busy(true);
    setS3Log(null);
    try {
      await onBeforeSync?.();
      const report = await vaultS3Sync(
        {
          ...s3Config,
          conflict_strategy: settings.syncConflictStrategy,
          auto_clean_orphans: settings.autoCleanOrphansOnSync,
          e2ee_passphrase: e2eePassphrase.trim() || undefined,
        },
        settings.s3SyncPrefix || "DocRunVault"
      );
      const logLines = [report.summary, ...report.details].join("\n");
      setS3Log(logLines);
      if (
        report.downloaded > 0 ||
        report.conflicts > 0 ||
        (report.deleted_local ?? 0) > 0
      ) {
        await onVaultRestored();
      }
      if ((report.orphan_detected ?? 0) > 0) {
        void handleScanOrphans();
      } else if ((report.orphan_cleaned ?? 0) > 0) {
        setOrphanAssets([]);
        setOrphanSelected(new Set());
      }
      onShowToast(report.summary);
    } catch (err) {
      setS3Log(String(err));
    } finally {
      setS3Busy(false);
    }
  };

  const handleWebdavTest = async () => {
    setWebdavBusy(true);
    setWebdavLog(null);
    try {
      const res = await vaultWebdavTest(webdavConfig);
      setWebdavLog(res.message);
      onShowToast(res.message);
    } catch (err) {
      setWebdavLog(String(err));
    } finally {
      setWebdavBusy(false);
    }
  };

  const handleWebdavSync = async () => {
    setWebdavBusy(true);
    setWebdavLog(null);
    try {
      await onBeforeSync?.();
      const report = await vaultWebdavSync({
        ...webdavConfig,
        conflict_strategy: settings.syncConflictStrategy,
        auto_clean_orphans: settings.autoCleanOrphansOnSync,
        e2ee_passphrase: e2eePassphrase.trim() || undefined,
      });
      const logLines = [report.summary, ...report.details].join("\n");
      setWebdavLog(logLines);
      if (
        report.downloaded > 0 ||
        report.conflicts > 0 ||
        (report.deleted_local ?? 0) > 0
      ) {
        await onVaultRestored();
      }
      if ((report.orphan_detected ?? 0) > 0) {
        void handleScanOrphans();
      } else if ((report.orphan_cleaned ?? 0) > 0) {
        setOrphanAssets([]);
        setOrphanSelected(new Set());
      }
      onShowToast(report.summary);
    } catch (err) {
      setWebdavLog(String(err));
    } finally {
      setWebdavBusy(false);
    }
  };

  const updateBaiduField = useCallback((patch: Partial<BaiduPanConfig>) => {
    if (patch.secret_key !== undefined) {
      void saveSecret(SECRET_KEYS.BAIDU_SECRET_KEY, patch.secret_key);
    }
    if (patch.access_token !== undefined) {
      void saveSecret(SECRET_KEYS.BAIDU_ACCESS_TOKEN, patch.access_token);
    }
    if (patch.refresh_token !== undefined) {
      void saveSecret(SECRET_KEYS.BAIDU_REFRESH_TOKEN, patch.refresh_token);
    }
    setBaiduConfig((prev) => {
      const next = { ...prev, ...patch };
      if (typeof localStorage !== "undefined") {
        try {
          const toPersist = isTauriRuntime()
            ? { ...next, secret_key: "", access_token: "", refresh_token: "" }
            : next;
          localStorage.setItem(BAIDU_PAN_STORAGE_KEY, JSON.stringify(toPersist));
        } catch {
          // ignore
        }
      }
      return next;
    });
  }, []);

  const isBaiduLoggedIn = Boolean(baiduConfig.access_token.trim());
  const effectiveBaiduAppKey =
    baiduConfig.app_key.trim() || baiduDefaults?.app_key || "";
  const hasEffectiveBaiduSecret = Boolean(
    baiduConfig.secret_key.trim() || baiduDefaults?.has_builtin_secret
  );

  // Load optional compile-time official app defaults once when Sync or Backup tab opens
  useEffect(() => {
    if (!open || (tab !== "sync" && tab !== "backup") || baiduDefaults) return;
    void vaultBaiduBuiltinDefaults()
      .then((defs) => {
        setBaiduDefaults(defs);
        if (defs.has_builtin_app && defs.default_remote_root) {
          setBaiduConfig((prev) => {
            if (prev.remote_root === "/apps/DocRun/Vault") {
              return { ...prev, remote_root: defs.default_remote_root };
            }
            return prev;
          });
        }
      })
      .catch(() => {
        // ignore
      });
  }, [open, tab, baiduDefaults]);

  // Listen for automatic callback completion from docrun.ink relay or built-in OAuth window (Desktop & Android)
  useEffect(() => {
    if (!open) return;
    return onBaiduOAuthResult({
      onSuccess: (ev) => {
        setBaiduDeviceCode(null);
        setBaiduDeviceRemain(0);
        const autoRoot =
          ev.app_name &&
          (!baiduConfig.remote_root.trim() ||
            baiduConfig.remote_root.trim() === "/apps/DocRun/Vault")
            ? `/apps/${ev.app_name}/Vault`
            : undefined;
        updateBaiduField({
          access_token: ev.token.access_token,
          refresh_token: ev.token.refresh_token || "",
          expires_at_unix: ev.token.expires_at_unix,
          ...(ev.oauth_relay_url ? { oauth_relay_url: ev.oauth_relay_url } : {}),
          ...(autoRoot ? { remote_root: autoRoot } : {}),
        });
        if (ev.user) {
          setBaiduUser(ev.user);
          setBaiduLog(ev.user.message);
          onShowToast(ev.user.message);
        } else {
          const msg =
            ev.mode === "relay"
              ? "已通过 docrun.ink 官方安全通道完成百度网盘授权（支持自动续期）"
              : ev.mode === "code"
                ? "百度网盘官方 OAuth 授权成功（支持自动续期）"
                : "百度网盘官方简化模式授权成功（有效期 30 天）";
          setBaiduLog(msg);
          onShowToast(msg);
        }
      },
      onAndroidCallbackUrl: (callbackUrl) => {
        setBaiduBusy(true);
        void vaultBaiduCompleteOAuthCallback({
          callbackUrl,
          appKey: baiduConfig.app_key,
          secretKey: baiduConfig.secret_key,
          relayUrl: baiduConfig.oauth_relay_url || DEFAULT_BAIDU_RELAY_URL,
        })
          .then((ev) => {
            const autoRoot =
              ev.app_name &&
              (!baiduConfig.remote_root.trim() ||
                baiduConfig.remote_root.trim() === "/apps/DocRun/Vault")
                ? `/apps/${ev.app_name}/Vault`
                : undefined;
            updateBaiduField({
              access_token: ev.token.access_token,
              refresh_token: ev.token.refresh_token || "",
              expires_at_unix: ev.token.expires_at_unix,
              ...(ev.oauth_relay_url ? { oauth_relay_url: ev.oauth_relay_url } : {}),
              ...(autoRoot ? { remote_root: autoRoot } : {}),
            });
            if (ev.user) {
              setBaiduUser(ev.user);
              setBaiduLog(ev.user.message);
              onShowToast(ev.user.message);
            } else {
              setBaiduLog("百度网盘官方授权成功！");
              onShowToast("百度网盘授权成功");
            }
          })
          .catch((err) => {
            setBaiduLog(String(err));
          })
          .finally(() => {
            setBaiduBusy(false);
          });
      },
      onError: (err) => {
        setBaiduLog(err);
      },
    });
  }, [
    open,
    baiduConfig.app_key,
    baiduConfig.secret_key,
    baiduConfig.oauth_relay_url,
    baiduConfig.remote_root,
    updateBaiduField,
    onShowToast,
  ]);

  // Official Device Code (设备码模式) QR polling timer (>= 5s interval per official docs)
  useEffect(() => {
    if (!open || !baiduDeviceCode) return;
    const intervalMs = Math.max(5, baiduDeviceCode.interval) * 1000;
    let stopped = false;

    const countdown = window.setInterval(() => {
      setBaiduDeviceRemain((prev) => {
        if (prev <= 1) {
          setBaiduDeviceCode(null);
          setBaiduLog("设备码二维码已过期，请重新点击「手机扫码授权」。");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    const poll = window.setInterval(() => {
      if (stopped) return;
      void vaultBaiduDeviceToken({
        appKey: baiduConfig.app_key,
        secretKey: baiduConfig.secret_key,
        deviceCode: baiduDeviceCode.device_code,
      })
        .then((res) => {
          if (stopped) return;
          if (res.status === "authorized" && res.token) {
            stopped = true;
            setBaiduDeviceCode(null);
            setBaiduDeviceRemain(0);
            updateBaiduField({
              access_token: res.token.access_token,
              refresh_token: res.token.refresh_token || "",
              expires_at_unix: res.token.expires_at_unix,
            });
            if (res.user) {
              setBaiduUser(res.user);
            }
            setBaiduLog(res.message);
            onShowToast(res.message);
          } else if (res.status === "expired" || res.status === "denied" || res.status === "error") {
            stopped = true;
            setBaiduDeviceCode(null);
            setBaiduDeviceRemain(0);
            setBaiduLog(res.message);
          }
        })
        .catch(() => {
          // Transient network hiccup; keep polling until expiry
        });
    }, intervalMs);

    return () => {
      stopped = true;
      window.clearInterval(countdown);
      window.clearInterval(poll);
    };
  }, [
    open,
    baiduDeviceCode,
    baiduConfig.app_key,
    baiduConfig.secret_key,
    updateBaiduField,
    onShowToast,
  ]);

  const baiduDeviceQrMatrix = useMemo(() => {
    if (!baiduDeviceCode?.qr_content) return null;
    try {
      return generateQrMatrix(baiduDeviceCode.qr_content);
    } catch {
      return null;
    }
  }, [baiduDeviceCode]);

  const handleBaiduRelayLogin = async () => {
    setBaiduBusy(true);
    setBaiduLog(null);
    setBaiduDeviceCode(null);
    try {
      const res = await vaultBaiduRelayLogin(
        baiduConfig.oauth_relay_url || DEFAULT_BAIDU_RELAY_URL
      );
      setBaiduLog(
        res.platform === "android"
          ? "已在应用内打开百度网盘官方授权页，确认授权后将自动返回完成绑定。"
          : "已在应用内置安全窗口中打开百度网盘官方登录页，扫码或输入账号授权后将自动关闭窗口并完成绑定。"
      );
    } catch (err) {
      setBaiduLog(String(err));
    } finally {
      setBaiduBusy(false);
    }
  };

  const handleBaiduOAuthWindowLogin = async () => {
    setBaiduLog(null);
    setBaiduDeviceCode(null);
    try {
      const res = await vaultBaiduOAuthWindowLogin({
        appKey: baiduConfig.app_key,
        secretKey: baiduConfig.secret_key,
      });
      setBaiduLog(
        res.mode === "code"
          ? "已打开百度官方 OAuth 授权窗口（授权码模式，支持自动续期），请登录并点击确认授权，完成后将自动关闭返回。"
          : "已打开百度官方 OAuth 授权窗口（简化模式，无需 SecretKey），请登录并点击确认授权，完成后将自动关闭返回。"
      );
    } catch (err) {
      setBaiduLog(String(err));
    }
  };

  const handleBaiduStartDeviceCode = async () => {
    setBaiduBusy(true);
    setBaiduLog(null);
    try {
      if (!hasEffectiveBaiduSecret) {
        setBaiduLog(
          "设备码扫码模式换取 Token 需要填写 SecretKey；如无 SecretKey，请直接点击「官方窗口登录授权」（自动走免 SecretKey 的官方简化模式）。"
        );
        return;
      }
      const dc = await vaultBaiduDeviceCode(baiduConfig.app_key);
      setBaiduDeviceCode(dc);
      setBaiduDeviceRemain(dc.expires_in);
      setBaiduLog(
        `请使用百度网盘 App / 百度 App / 微信扫描下方二维码确认授权（或访问 ${dc.verification_url} 输入用户码 ${dc.user_code}）。`
      );
    } catch (err) {
      setBaiduLog(String(err));
    } finally {
      setBaiduBusy(false);
    }
  };

  const handleBaiduOpenAuth = async () => {
    setBaiduLog(null);
    try {
      const url = await vaultBaiduAuthUrl(baiduConfig.app_key, false);
      await openExternalUrl(url);
      setBaiduLog(
        "已在系统浏览器打开百度官方 OAuth 授权页，同意授权后请复制页面中的授权码 (code) 粘贴到下方输入框。"
      );
    } catch (err) {
      setBaiduLog(String(err));
    }
  };

  const handleBaiduBindCode = async () => {
    setBaiduBusy(true);
    setBaiduLog(null);
    try {
      const tok = await vaultBaiduExchangeCode({
        appKey: baiduConfig.app_key,
        secretKey: baiduConfig.secret_key,
        code: baiduAuthCode,
      });
      const updatedCfg: BaiduPanConfig = {
        ...baiduConfig,
        access_token: tok.access_token,
        refresh_token: tok.refresh_token || "",
        expires_at_unix: tok.expires_at_unix,
      };
      updateBaiduField({
        access_token: updatedCfg.access_token,
        refresh_token: updatedCfg.refresh_token,
        expires_at_unix: updatedCfg.expires_at_unix,
      });
      setBaiduAuthCode("");
      setBaiduShowManualCode(false);
      try {
        const info = await vaultBaiduTest(updatedCfg);
        setBaiduUser(info);
        setBaiduLog(info.message);
        onShowToast(info.message);
      } catch {
        setBaiduLog("百度网盘官方 OAuth 授权成功，Access Token 与 Refresh Token 已保存。");
        onShowToast("百度网盘授权成功");
      }
    } catch (err) {
      setBaiduLog(String(err));
    } finally {
      setBaiduBusy(false);
    }
  };

  const handleBaiduTest = async () => {
    setBaiduBusy(true);
    setBaiduLog(null);
    try {
      const info = await vaultBaiduTest(baiduConfig);
      if (info.refreshed_token) {
        updateBaiduField({
          access_token: info.refreshed_token.access_token,
          refresh_token:
            info.refreshed_token.refresh_token || baiduConfig.refresh_token,
          expires_at_unix: info.refreshed_token.expires_at_unix,
        });
      }
      setBaiduUser(info);
      setBaiduLog(info.message);
      onShowToast(info.message);
    } catch (err) {
      setBaiduLog(String(err));
    } finally {
      setBaiduBusy(false);
    }
  };

  const handleBaiduSync = async () => {
    setBaiduBusy(true);
    setBaiduLog(null);
    try {
      await onBeforeSync?.();
      const report = await vaultBaiduSync({
        ...baiduConfig,
        conflict_strategy: settings.syncConflictStrategy,
        auto_clean_orphans: settings.autoCleanOrphansOnSync,
        e2ee_passphrase: e2eePassphrase.trim() || undefined,
      });
      if (report.refreshed_token) {
        updateBaiduField({
          access_token: report.refreshed_token.access_token,
          refresh_token:
            report.refreshed_token.refresh_token || baiduConfig.refresh_token,
          expires_at_unix: report.refreshed_token.expires_at_unix,
        });
      }
      const logLines = [report.summary, ...report.details].join("\n");
      setBaiduLog(logLines);
      if (
        report.downloaded > 0 ||
        report.conflicts > 0 ||
        (report.deleted_local ?? 0) > 0
      ) {
        await onVaultRestored();
      }
      if ((report.orphan_detected ?? 0) > 0) {
        void handleScanOrphans();
      } else if ((report.orphan_cleaned ?? 0) > 0) {
        setOrphanAssets([]);
        setOrphanSelected(new Set());
      }
      onShowToast(report.summary);
    } catch (err) {
      setBaiduLog(String(err));
    } finally {
      setBaiduBusy(false);
    }
  };

  const handleBaiduUnbind = () => {
    setBaiduDeviceCode(null);
    setBaiduDeviceRemain(0);
    updateBaiduField({
      access_token: "",
      refresh_token: "",
      expires_at_unix: 0,
    });
    setBaiduUser(null);
    setBaiduLog("已退出百度网盘 OAuth 授权（本地笔记未受影响）。");
  };

  const toggleBackupTarget = (target: BackupTargetId) => {
    const current = settings.backupTargets;
    const next = current.includes(target)
      ? current.filter((t) => t !== target)
      : [...current, target];
    updateSettings({ backupTargets: next });
  };

  const runSingleBackupTarget = async (
    target: BackupTargetId,
    labelText: string
  ): Promise<{ ok: boolean; label: string; detail: string }> => {
    if (target === "local") {
      try {
        const snap = await vaultCreateBackup(
          labelText || undefined,
          settings.maxBackups
        );
        await refreshSyncInfo();
        return {
          ok: true,
          label: "本地安全快照",
          detail: `✓ [本地快照] 已创建 ${snap.label}（${snap.file_count} 文件，${formatBytes(snap.total_bytes)}）`,
        };
      } catch (err) {
        return {
          ok: false,
          label: "本地安全快照",
          detail: `✗ [本地快照] 失败：${String(err)}`,
        };
      }
    }

    if (target === "baidu") {
      if (!baiduConfig.access_token.trim()) {
        return {
          ok: false,
          label: "百度网盘",
          detail: "✗ [百度网盘] 尚未登录授权，请先点击一键登录百度网盘",
        };
      }
      try {
        const report = await vaultBaiduBackup(
          baiduConfig,
          settings.baiduBackupRoot || "/apps/docrun/Backups",
          settings.cloudBackupTimestamped
        );
        if (report.refreshed_token) {
          updateBaiduField({
            access_token: report.refreshed_token.access_token,
            refresh_token:
              report.refreshed_token.refresh_token || baiduConfig.refresh_token,
            expires_at_unix: report.refreshed_token.expires_at_unix,
          });
        }
        return {
          ok: true,
          label: "百度网盘",
          detail: `✓ [百度网盘] ${report.summary}`,
        };
      } catch (err) {
        return {
          ok: false,
          label: "百度网盘",
          detail: `✗ [百度网盘] 备份失败：${String(err)}`,
        };
      }
    }

    if (target === "webdav") {
      if (!webdavConfig.endpoint_url.trim()) {
        return {
          ok: false,
          label: "WebDAV",
          detail: "✗ [WebDAV] 尚未填写服务器地址，请先在下方配置",
        };
      }
      try {
        const report = await vaultWebdavBackup(
          webdavConfig,
          settings.webdavBackupRoot || "DocRunBackups",
          settings.cloudBackupTimestamped
        );
        return {
          ok: true,
          label: "WebDAV",
          detail: `✓ [WebDAV] ${report.summary}`,
        };
      } catch (err) {
        return {
          ok: false,
          label: "WebDAV",
          detail: `✗ [WebDAV] 备份失败：${String(err)}`,
        };
      }
    }

    if (target === "s3") {
      if (!isS3Configured) {
        return {
          ok: false,
          label: "S3 对象存储",
          detail: "✗ [S3 对象存储] 尚未填写完整的端点 / Bucket / AccessKey / SecretKey",
        };
      }
      try {
        const report = await vaultS3Backup(
          s3Config,
          settings.cloudBackupTimestamped
        );
        return {
          ok: true,
          label: "S3 对象存储",
          detail: `✓ [S3] ${report.summary}`,
        };
      } catch (err) {
        return {
          ok: false,
          label: "S3 对象存储",
          detail: `✗ [S3] 备份失败：${String(err)}`,
        };
      }
    }

    // git: strictly one-way commit & push (doPull = false, never modifies local notes)
    if (!gitStatus?.git_available || !gitStatus.is_repo) {
      return {
        ok: false,
        label: "Git 仓库",
        detail: "✗ [Git 仓库] 当前 Vault 尚未初始化 Git 仓库",
      };
    }
    try {
      const msg = labelText
        ? `backup: ${labelText}`
        : `backup: DocRun vault snapshot (${new Date().toLocaleString()})`;
      const res = await vaultGitSync({
        commitMessage: msg,
        doPull: false,
        doPush: Boolean(gitStatus.remote_url),
      });
      await refreshSyncInfo();
      return {
        ok: res.ok,
        label: "Git 仓库",
        detail: `${res.ok ? "✓" : "✗"} [Git 仓库] ${res.summary}`,
      };
    } catch (err) {
      return {
        ok: false,
        label: "Git 仓库",
        detail: `✗ [Git 仓库] 备份失败：${String(err)}`,
      };
    }
  };

  const handleMultiBackupRun = async (onlyTarget?: BackupTargetId) => {
    const targets = onlyTarget ? [onlyTarget] : settings.backupTargets;
    if (targets.length === 0) {
      onShowToast("请先勾选至少一个备份存储目标");
      return;
    }
    setMultiBackupBusy(true);
    const labelText = backupLabel.trim();
    const lines: string[] = [];
    let okCount = 0;
    try {
      for (const target of targets) {
        const res = await runSingleBackupTarget(target, labelText);
        lines.push(res.detail);
        if (res.ok) okCount += 1;
        setMultiBackupLog(lines.join("\n"));
      }
      if (!onlyTarget && okCount > 0 && labelText) {
        setBackupLabel("");
      }
      onShowToast(
        okCount === targets.length
          ? `多端备份完成：${okCount}/${targets.length} 个存储全部成功`
          : `多端备份结束：成功 ${okCount}/${targets.length}，详见日志`
      );
    } finally {
      setMultiBackupBusy(false);
    }
  };

  const revokeAllOrphanThumbs = useCallback(() => {
    for (const url of Object.values(orphanThumbsRef.current)) {
      URL.revokeObjectURL(url);
    }
    orphanThumbsRef.current = {};
    setOrphanThumbs({});
  }, []);

  useEffect(() => {
    if (!open) {
      revokeAllOrphanThumbs();
      setOrphanConfirmMode(null);
    }
    return () => {
      revokeAllOrphanThumbs();
    };
  }, [open, revokeAllOrphanThumbs]);

  const handleScanOrphans = useCallback(async () => {
    setOrphanBusy(true);
    setOrphanConfirmMode(null);
    revokeAllOrphanThumbs();
    try {
      const items = await vaultFindOrphanAssets();
      setOrphanAssets(items);
      // Auto-select purely unreferenced orphans; leave trash-only items unchecked for safety
      const initialSel = new Set(
        items.filter((a) => !a.in_trash_only).map((a) => a.rel_path)
      );
      setOrphanSelected(initialSel);
      const deadCount = items.filter((a) => !a.in_trash_only).length;
      const trashCount = items.length - deadCount;
      onShowToast(
        items.length === 0
          ? "扫描完成，没有发现未引用的孤儿图片或附件"
          : trashCount > 0
            ? `发现 ${items.length} 个孤儿文件（彻底孤立 ${deadCount}，仅回收站引用 ${trashCount}）`
            : `发现 ${items.length} 个未被任何笔记引用的孤儿图片/附件`
      );
      // Lazily load image thumbnails for up to 60 items so users can visually verify
      const imageItems = items
        .filter(
          (a) =>
            a.is_image ||
            /\.(png|jpe?g|webp|gif|svg|bmp|avif|ico)$/i.test(a.rel_path)
        )
        .slice(0, 60);
      void Promise.all(
        imageItems.map(async (item) => {
          const url = await loadVaultAssetBlobUrl(item.rel_path);
          if (!url) return;
          orphanThumbsRef.current[item.rel_path] = url;
          setOrphanThumbs((prev) => ({ ...prev, [item.rel_path]: url }));
        })
      );
    } catch (err) {
      onShowToast(`扫描失败：${String(err)}`);
    } finally {
      setOrphanBusy(false);
    }
  }, [onShowToast, revokeAllOrphanThumbs]);

  useEffect(() => {
    if (
      open &&
      autoScanOrphansNonce > 0 &&
      autoScanOrphansNonce !== lastAutoScanNonceRef.current
    ) {
      lastAutoScanNonceRef.current = autoScanOrphansNonce;
      void handleScanOrphans();
    }
  }, [open, autoScanOrphansNonce, handleScanOrphans]);

  const handleCleanOrphans = async (andSyncCloud: boolean) => {
    if (!orphanAssets || orphanSelected.size === 0) return;
    const targets = orphanAssets
      .filter((a) => orphanSelected.has(a.rel_path))
      .map((a) => a.rel_path);
    if (targets.length === 0) return;

    setOrphanBusy(true);
    setOrphanConfirmMode(null);
    try {
      const res = await vaultCleanOrphanAssets(targets);
      const removedSet = new Set(targets);
      for (const p of targets) {
        const url = orphanThumbsRef.current[p];
        if (url) {
          URL.revokeObjectURL(url);
          delete orphanThumbsRef.current[p];
        }
      }
      setOrphanThumbs({ ...orphanThumbsRef.current });
      setOrphanAssets((prev) =>
        prev ? prev.filter((a) => !removedSet.has(a.rel_path)) : []
      );
      setOrphanSelected((prev) => {
        const next = new Set(prev);
        for (const p of targets) next.delete(p);
        return next;
      });
      onShowToast(
        `已清理 ${res.deleted_count} 个孤儿图片/附件，释放 ${formatBytes(res.freed_bytes)}`
      );
      if (andSyncCloud && onTriggerCloudSync) {
        await onTriggerCloudSync();
      }
    } catch (err) {
      onShowToast(`清理失败：${String(err)}`);
    } finally {
      setOrphanBusy(false);
    }
  };

  const handleBatchExportHtml = async () => {
    if (!vault) return;
    setBundleExportBusy(true);
    try {
      const res = await exportVaultBundleHtml({
        vaultName: vault.name,
        entries: vault.entries,
      });
      if (res) {
        onShowToast(`已批量导出 ${res.noteCount} 篇笔记至离线 HTML 合集`);
      }
    } catch (err) {
      onShowToast(`批量导出失败：${String(err)}`);
    } finally {
      setBundleExportBusy(false);
    }
  };


  const handleCreateBackup = async () => {
    setBackupBusy(true);
    try {
      const snap = await vaultCreateBackup(
        backupLabel.trim() || undefined,
        settings.maxBackups
      );
      setBackupLabel("");
      await refreshSyncInfo();
      onShowToast(`已创建本地快照：${snap.label}（${snap.file_count} 文件）`);
    } catch (err) {
      onShowToast(`备份失败：${String(err)}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreBackup = async (snap: BackupSnapshot) => {
    setBackupBusy(true);
    try {
      await vaultRestoreBackup(snap.id);
      await onVaultRestored();
      await refreshSyncInfo();
      onShowToast(`已还原至快照「${snap.label}」（已自动保存还原前保护快照）`);
    } catch (err) {
      onShowToast(`还原失败：${String(err)}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const handleDeleteBackup = async (id: string) => {
    try {
      await vaultDeleteBackup(id);
      await refreshSyncInfo();
    } catch (err) {
      onShowToast(`删除失败：${String(err)}`);
    }
  };

  const handleGitInit = async () => {
    setGitBusy(true);
    setGitLog(null);
    try {
      const res = await vaultGitInit();
      setGitLog(`${res.summary}\n${res.stdout}\n${res.stderr}`.trim());
      await refreshSyncInfo();
      onShowToast(res.summary);
    } catch (err) {
      setGitLog(String(err));
    } finally {
      setGitBusy(false);
    }
  };

  const handleGitSetRemote = async () => {
    const url = gitRemoteDraft.trim();
    if (!url) return;
    setGitBusy(true);
    setGitLog(null);
    try {
      const res = await vaultGitSetRemote(url);
      setGitLog(`${res.summary}\n${res.stdout}\n${res.stderr}`.trim());
      await refreshSyncInfo();
      onShowToast(res.summary);
    } catch (err) {
      setGitLog(String(err));
    } finally {
      setGitBusy(false);
    }
  };

  const handleGitSync = async (doPull: boolean, doPush: boolean) => {
    setGitBusy(true);
    setGitLog(null);
    try {
      const res = await vaultGitSync({
        commitMessage: gitCommitMsg,
        doPull,
        doPush,
      });
      setGitLog(`${res.summary}\n${res.stdout}\n${res.stderr}`.trim());
      if (doPull && res.ok) {
        await onVaultRestored();
      }
      await refreshSyncInfo();
      onShowToast(res.summary);
    } catch (err) {
      setGitLog(String(err));
    } finally {
      setGitBusy(false);
    }
  };

  return {
    backups,
    backupLabel,
    setBackupLabel,
    backupBusy,
    multiBackupBusy,
    multiBackupLog,
    gitStatus,
    gitCommitMsg,
    setGitCommitMsg,
    gitRemoteDraft,
    setGitRemoteDraft,
    gitBusy,
    gitLog,
    webdavConfig,
    e2eePassphrase,
    setE2eePassphrase,
    webdavBusy,
    webdavLog,
    s3Config,
    s3Busy,
    s3Log,
    isS3Configured,
    baiduConfig,
    baiduDefaults,
    baiduAuthCode,
    setBaiduAuthCode,
    baiduUser,
    baiduBusy,
    baiduLog,
    baiduDeviceCode,
    setBaiduDeviceCode,
    baiduDeviceRemain,
    setBaiduDeviceRemain,
    baiduDeviceQrMatrix,
    baiduShowManualCode,
    setBaiduShowManualCode,
    baiduShowCustomApp,
    setBaiduShowCustomApp,
    baiduEditCreds,
    setBaiduEditCreds,
    isBaiduLoggedIn,
    effectiveBaiduAppKey,
    hasEffectiveBaiduSecret,
    orphanAssets,
    orphanBusy,
    orphanSelected,
    setOrphanSelected,
    orphanConfirmMode,
    setOrphanConfirmMode,
    orphanThumbs,
    bundleExportBusy,
    updateWebdavField,
    updateS3Field,
    updateBaiduField,
    handleS3Test,
    handleS3Sync,
    handleWebdavTest,
    handleWebdavSync,
    handleBaiduRelayLogin,
    handleBaiduOAuthWindowLogin,
    handleBaiduStartDeviceCode,
    handleBaiduOpenAuth,
    handleBaiduBindCode,
    handleBaiduTest,
    handleBaiduSync,
    handleBaiduUnbind,
    toggleBackupTarget,
    handleMultiBackupRun,
    handleScanOrphans,
    handleCleanOrphans,
    handleBatchExportHtml,
    handleCreateBackup,
    handleRestoreBackup,
    handleDeleteBackup,
    handleGitInit,
    handleGitSetRemote,
    handleGitSync,
    refreshSyncInfo,
  };
}

export type SyncBackupState = ReturnType<typeof useSyncBackupState>;

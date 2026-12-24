import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  Cloud,
  CloudOff,
  Code2,
  Database,
  Download,
  ExternalLink,
  GitBranch,
  Globe,
  HardDrive,
  ImageOff,
  KeyRound,
  Keyboard,
  Loader2,
  LogIn,
  LogOut,
  Palette,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  Sliders,
  Trash2,
  UploadCloud,
  Wifi,
  X,
} from "lucide-react";
import {
  deleteCustomRunner,
  fetchRunners,
  listCustomRunners,
  listSystemFonts,
  loadVaultAssetBlobUrl,
  onBaiduOAuthResult,
  openExternalUrl,
  saveCustomRunner,
  vaultBaiduAuthUrl,
  isTauriRuntime,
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
  type CustomRunnerFile,
  type GitVaultStatus,
  type OrphanAssetInfo,
  type S3BackupConfig,
  type SystemFontInfo,
  type WebDavConfig,
} from "../lib/ipc";
import { exportVaultBundleHtml } from "../lib/exporter";
import { generateQrMatrix } from "../lib/qrcode";
import {
  CODE_FONT_OPTIONS,
  DEFAULT_GITHUB_MIRROR_URL,
  DEFAULT_KEYBINDINGS,
  UI_FONT_OPTIONS,
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  UI_ZOOM_PRESETS,
  formatShortcutFromEvent,
  resolveCodeFontStack,
  resolveUiFontStack,
  stepUiZoom,
  type BackupTargetId,
  type CodeFontPreset,
  type ContentWidthMode,
  type ProseFontFamily,
  type ShortcutActionId,
  type SyncProviderId,
  type UiFontPreset,
} from "../lib/settings";
import { APP_THEMES } from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";
import { getCachedSecret, saveSecret, SECRET_KEYS } from "../lib/secureStore";
import { UpdateCheckCard } from "./UpdatePanel";

type SettingsTab =
  | "general"
  | "appearance"
  | "editor"
  | "sync"
  | "backup"
  | "keymaps"
  | "sandbox";

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  autoScanOrphansNonce?: number;
  onClose: () => void;
  onBeforeSync?: () => Promise<void>;
  onTriggerCloudSync?: () => Promise<void>;
  onVaultRestored: () => Promise<void>;
  onOpenCompanion: () => void;
  onShowToast: (msg: string) => void;
}

const SHORTCUT_LABELS: Record<ShortcutActionId, { zh: string; en: string }> = {
  commandPalette: { zh: "全局命令面板与搜索", en: "Command Palette & Search" },
  save: { zh: "立即保存当前笔记", en: "Save Current Note" },
  newNote: { zh: "新建 Markdown 笔记", en: "New Markdown Note" },
  toggleMode: { zh: "切换渲染 / 源码模式", en: "Toggle WYSIWYG / Source" },
  toggleSidebar: { zh: "显示 / 隐藏左侧边栏", en: "Toggle Sidebar" },
  toggleReader: { zh: "显示 / 隐藏右侧阅读器", en: "Toggle Reader Pane" },
  openSettings: { zh: "打开偏好设置", en: "Open Settings" },
  globalReplace: { zh: "跨文档全局查找替换", en: "Vault Global Replace" },
  openTemplates: { zh: "打开模板库", en: "Open Templates" },
  openHistory: { zh: "打开历史版本与回收站", en: "History & Trash" },
  toggleSplit: { zh: "切换双文档分屏对照", en: "Toggle Dual-Note Split" },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUnix(ts: number): string {
  if (!ts) return "";
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return String(ts);
  }
}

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

const CUSTOM_RUNNER_TEMPLATES: { id: string; label: string; toml: string }[] = [
  {
    id: "lua",
    label: "Lua",
    toml: `id = "lua"
display_name = "Lua"
aliases = ["lua5"]
file_ext = "lua"
run = ["lua", "{file}"]
timeout_secs = 15
memory_mb = 256
allow_network = false
`,
  },
  {
    id: "ruby",
    label: "Ruby",
    toml: `id = "ruby"
display_name = "Ruby"
aliases = ["rb"]
file_ext = "rb"
run = ["ruby", "{file}"]
timeout_secs = 15
memory_mb = 256
allow_network = false
`,
  },
  {
    id: "php",
    label: "PHP",
    toml: `id = "php"
display_name = "PHP"
aliases = []
file_ext = "php"
run = ["php", "{file}"]
timeout_secs = 15
memory_mb = 256
allow_network = false
`,
  },
  {
    id: "perl",
    label: "Perl",
    toml: `id = "perl"
display_name = "Perl"
aliases = ["pl"]
file_ext = "pl"
run = ["perl", "{file}"]
timeout_secs = 15
memory_mb = 256
allow_network = false
`,
  },
];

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

export default function SettingsModal({
  open,
  initialTab = "general",
  autoScanOrphansNonce = 0,
  onClose,
  onBeforeSync,
  onTriggerCloudSync,
  onVaultRestored,
  onOpenCompanion,
  onShowToast,
}: SettingsModalProps) {
  const {
    settings,
    updateSettings,
    resetSettings,
    appTheme,
    setAppTheme,
    notebookContextMode,
    setNotebookContextMode,
    runners,
    setRunners,
    vault,
  } = useDocRunStore();

  const isEn = settings.language === "en";
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [recordingAction, setRecordingAction] =
    useState<ShortcutActionId | null>(null);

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

  // Custom Runner TOML manager state
  const [customRunners, setCustomRunners] = useState<CustomRunnerFile[]>([]);
  const [runnerTomlDraft, setRunnerTomlDraft] = useState(CUSTOM_RUNNER_TEMPLATES[0].toml);
  const [runnerBusy, setRunnerBusy] = useState(false);
  const [runnerMsg, setRunnerMsg] = useState<string | null>(null);

  // Scanned local system fonts
  const [systemFonts, setSystemFonts] = useState<SystemFontInfo[]>([]);
  const [fontsLoading, setFontsLoading] = useState(false);
  const [fontsError, setFontsError] = useState<string | null>(null);
  const [fontPickerTarget, setFontPickerTarget] = useState<"ui" | "code" | null>(
    null
  );
  const [fontQuery, setFontQuery] = useState("");
  const [fontFilter, setFontFilter] = useState<"all" | "cjk" | "mono">("all");

  const scanFonts = useCallback(async (forceToast = false) => {
    setFontsLoading(true);
    setFontsError(null);
    try {
      const list = await listSystemFonts();
      setSystemFonts(list);
      if (forceToast) {
        onShowToast(
          list.length > 0
            ? `已扫描到 ${list.length} 款本机已安装字体`
            : "未检测到可列出的本机字体"
        );
      }
    } catch (err) {
      setFontsError(String(err));
    } finally {
      setFontsLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    if (open && tab === "appearance" && systemFonts.length === 0 && !fontsLoading) {
      void scanFonts(false);
    }
  }, [open, tab, systemFonts.length, fontsLoading, scanFonts]);

  const filteredSystemFonts = useMemo(() => {
    const q = fontQuery.trim().toLowerCase();
    return systemFonts.filter((f) => {
      if (fontFilter === "cjk" && !f.cjk) return false;
      if (fontFilter === "mono" && !f.monospace) return false;
      if (q && !f.family.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [systemFonts, fontQuery, fontFilter]);

  const uiSelectFonts = useMemo(() => {
    // Prioritize CJK-capable fonts at top for quick Chinese/English selection
    return [...systemFonts].sort((a, b) => {
      if (a.cjk !== b.cjk) return a.cjk ? -1 : 1;
      return a.family.localeCompare(b.family);
    });
  }, [systemFonts]);

  const codeSelectFonts = useMemo(() => {
    return [...systemFonts].sort((a, b) => {
      if (a.monospace !== b.monospace) return a.monospace ? -1 : 1;
      return a.family.localeCompare(b.family);
    });
  }, [systemFonts]);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setRecordingAction(null);
    }
  }, [open, initialTab]);

  const refreshSyncInfo = useCallback(async () => {
    try {
      const [b, g] = await Promise.all([vaultListBackups(), vaultGitStatus()]);
      setBackups(b);
      setGitStatus(g);
    } catch {
      // ignore before vault loads
    }
  }, []);

  const refreshCustomRunners = useCallback(async () => {
    try {
      const list = await listCustomRunners();
      setCustomRunners(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (open && (tab === "sync" || tab === "backup")) {
      void refreshSyncInfo();
    }
    if (open && tab === "sandbox") {
      void refreshCustomRunners();
    }
  }, [open, tab, refreshSyncInfo, refreshCustomRunners]);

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

  const handleSaveCustomRunner = async () => {
    if (!runnerTomlDraft.trim()) return;
    setRunnerBusy(true);
    setRunnerMsg(null);
    try {
      const saved = await saveCustomRunner(runnerTomlDraft);
      await refreshCustomRunners();
      const updatedList = await fetchRunners();
      setRunners(updatedList);
      setRunnerMsg(`已保存自定义语言 Runner：${saved.display_name} (${saved.id})`);
      onShowToast(`已启用自定义语言：${saved.display_name}`);
    } catch (err) {
      setRunnerMsg(`校验或保存失败：${String(err)}`);
    } finally {
      setRunnerBusy(false);
    }
  };

  const handleDeleteCustomRunner = async (id: string) => {
    setRunnerBusy(true);
    setRunnerMsg(null);
    try {
      await deleteCustomRunner(id);
      await refreshCustomRunners();
      const updatedList = await fetchRunners();
      setRunners(updatedList);
      onShowToast(`已删除自定义 Runner：${id}`);
    } catch (err) {
      setRunnerMsg(String(err));
    } finally {
      setRunnerBusy(false);
    }
  };

  // Capture keybinding when recording
  useEffect(() => {
    if (!open || !recordingAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingAction(null);
        return;
      }
      const formatted = formatShortcutFromEvent(e);
      if (!formatted) return;
      updateSettings({
        keybindings: {
          ...settings.keybindings,
          [recordingAction]: formatted,
        },
      });
      setRecordingAction(null);
      onShowToast(
        isEn
          ? `Shortcut updated: ${formatted}`
          : `快捷键已更新为 ${formatted}`
      );
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, recordingAction, settings.keybindings, updateSettings, onShowToast, isEn]);

  // Escape to close modal when not recording
  useEffect(() => {
    if (!open || recordingAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, recordingAction, onClose]);

  if (!open) return null;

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

  const navItems: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    {
      id: "general",
      label: isEn ? "General & Language" : "通用与语言",
      icon: <Globe className="h-3.5 w-3.5" />,
    },
    {
      id: "appearance",
      label: isEn ? "Appearance & Type" : "外观与排版",
      icon: <Palette className="h-3.5 w-3.5" />,
    },
    {
      id: "editor",
      label: isEn ? "Editor & Writing" : "编辑器与写作",
      icon: <Sliders className="h-3.5 w-3.5" />,
    },
    {
      id: "sync",
      label: isEn ? "Cloud Sync" : "云同步",
      icon: <Cloud className="h-3.5 w-3.5" />,
    },
    {
      id: "backup",
      label: isEn ? "Multi-Backup" : "多端备份",
      icon: <Archive className="h-3.5 w-3.5" />,
    },
    {
      id: "keymaps",
      label: isEn ? "Keybindings" : "快捷键自定义",
      icon: <Keyboard className="h-3.5 w-3.5" />,
    },
    {
      id: "sandbox",
      label: isEn ? "Sandbox & Reader" : "沙箱与阅读器",
      icon: <Code2 className="h-3.5 w-3.5" />,
    },
  ];

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 sm:h-[82vh] sm:max-h-[680px] sm:max-w-4xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              {isEn ? "DocRun Settings" : "DocRun 偏好设置"}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                resetSettings();
                onShowToast(
                  isEn ? "Settings reset to defaults" : "已恢复全部默认设置"
                );
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 px-2 py-1 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{isEn ? "Reset Defaults" : "恢复默认"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Nav (Desktop) / Horizontal Tabs (Mobile) + Right Content */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-800 bg-slate-900/50 p-2 sm:w-48 sm:flex-col sm:space-y-1 sm:overflow-x-visible sm:border-b-0 sm:border-r sm:p-2.5">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-left text-xs transition sm:w-full sm:gap-2 ${
                  tab === item.id
                    ? "bg-sky-500/20 font-medium text-sky-300"
                    : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
                }`}
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="min-w-0 flex-1 overflow-y-auto p-3.5 text-xs sm:p-5">
            {/* TAB 1: GENERAL & LANGUAGE */}
            {tab === "general" && (
              <div className="space-y-5">
                <SettingRow
                  title={isEn ? "Interface Language" : "界面语言"}
                  desc={
                    isEn
                      ? "Switch UI menus, buttons, and status bar language."
                      : "切换顶部菜单、工具栏、设置与状态栏显示语言。"
                  }
                >
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5">
                    {(
                      [
                        ["zh-CN", "简体中文"],
                        ["en", "English"],
                      ] as const
                    ).map(([code, label]) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => updateSettings({ language: code })}
                        className={`rounded-md px-3 py-1 text-xs transition ${
                          settings.language === code
                            ? "bg-sky-500/20 font-medium text-sky-300"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Default Editor Mode" : "默认编辑模式"}
                  desc={
                    isEn
                      ? "Choose initial mode when launching DocRun."
                      : "打开应用时默认进入所见即所得渲染模式或纯 Markdown 源码模式。"
                  }
                >
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5">
                    {(
                      [
                        ["wysiwyg", isEn ? "WYSIWYG" : "渲染模式"],
                        ["source", isEn ? "Source" : "纯源码"],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => updateSettings({ defaultEditorMode: m })}
                        className={`rounded-md px-3 py-1 text-xs transition ${
                          settings.defaultEditorMode === m
                            ? "bg-sky-500/20 font-medium text-sky-300"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Restore Last Opened Note" : "启动时恢复上次打开的笔记"}
                  desc={
                    isEn
                      ? "Remember your last active note path across launches."
                      : "下次启动时自动定位到上次正在编辑的笔记。"
                  }
                >
                  <ToggleSwitch
                    checked={settings.restoreLastNote}
                    onChange={(v) => updateSettings({ restoreLastNote: v })}
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Show Bottom Status Bar" : "显示底部状态栏"}
                  desc={
                    isEn
                      ? "Displays word count, reading time, writing goal, and theme."
                      : "显示字数统计、阅读时长、每日写作目标进度与主题切换。"
                  }
                >
                  <ToggleSwitch
                    checked={settings.showStatusBar}
                    onChange={(v) => updateSettings({ showStatusBar: v })}
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Daily Writing Goal (chars)" : "每日写作目标字数"}
                  desc={
                    isEn
                      ? "Set 0 to hide the goal progress indicator in status bar."
                      : "设为 0 则隐藏状态栏目标进度条（默认 1000 字）。"
                  }
                >
                  <input
                    type="number"
                    min={0}
                    max={50000}
                    step={100}
                    value={settings.dailyWordGoal}
                    onChange={(e) =>
                      updateSettings({
                        dailyWordGoal: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-24 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "GitHub Update Mirror URL" : "GitHub 更新加速镜像"}
                  desc={
                    isEn
                      ? "Built-in mirror speeds up release checks and downloads with automatic fallback to official GitHub. Leave blank to prefer direct GitHub."
                      : "已内置加速镜像用于检测更新与下载安装包（异常时自动回退 GitHub 官方线路）；留空则优先直连官方。"
                  }
                >
                  <div className="flex w-full flex-col gap-1.5 sm:w-64">
                    <input
                      type="url"
                      value={settings.githubMirrorUrl}
                      onChange={(e) =>
                        updateSettings({ githubMirrorUrl: e.target.value })
                      }
                      placeholder={DEFAULT_GITHUB_MIRROR_URL}
                      className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                    />
                    <div className="flex items-center justify-end gap-1.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() =>
                          updateSettings({
                            githubMirrorUrl: DEFAULT_GITHUB_MIRROR_URL,
                          })
                        }
                        className="rounded border border-slate-700/80 px-1.5 py-0.5 text-slate-300 hover:border-sky-500/50 hover:text-sky-300"
                      >
                        {isEn ? "Built-in Mirror" : "内置镜像"}
                      </button>
                      <button
                        type="button"
                        onClick={() => updateSettings({ githubMirrorUrl: "" })}
                        className="rounded border border-slate-700/80 px-1.5 py-0.5 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                      >
                        {isEn ? "Direct GitHub" : "直连官方"}
                      </button>
                    </div>
                  </div>
                </SettingRow>

                <UpdateCheckCard isEn={isEn} onShowToast={onShowToast} />
              </div>
            )}

            {/* TAB 2: APPEARANCE & TYPOGRAPHY */}
            {tab === "appearance" && (
              <div className="space-y-5">
                <div>
                  <div className="mb-2 text-xs font-semibold text-slate-200">
                    {isEn
                      ? `Color Theme (${APP_THEMES.length} Presets)`
                      : `全局配色主题（${APP_THEMES.length} 款预设）`}
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {APP_THEMES.map((t) => {
                      const active = appTheme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setAppTheme(t.id)}
                          className={`flex items-center gap-2 rounded-xl border p-2 text-left transition ${
                            active
                              ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                              : "border-slate-800 bg-slate-900/50 text-slate-200 hover:border-slate-700"
                          }`}
                        >
                          <span
                            className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-500/60"
                            style={{ backgroundColor: t.swatchBg }}
                          >
                            <span
                              className="h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: t.swatchAccent }}
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between text-[11px] font-medium">
                              <span className="truncate">{t.name}</span>
                              {active && <Check className="h-3 w-3 text-sky-400" />}
                            </span>
                            <span className="block truncate text-[9px] text-slate-500">
                              {t.group === "light" ? "浅色" : "深色"}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <SettingRow
                  title={isEn ? "E-Ink Navigation Mode" : "水墨屏浏览方式"}
                  desc={
                    isEn
                      ? "Choose instant page-turning or minimal-motion scrolling when using the E-Ink theme."
                      : "在水墨纯黑皮肤或 DocRun Ink 中选择「翻页」（瞬时翻页 + 左右按钮）或「滑动」（普通上下滑动，仍保留无动画/无闪烁优化）。"
                  }
                >
                  <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        updateSettings({ einkNavMode: "paginated" })
                      }
                      className={`rounded-md px-3 py-1 font-medium ${
                        settings.einkNavMode === "paginated"
                          ? "bg-sky-500/20 text-sky-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {isEn ? "Page Turn" : "翻页（推荐）"}
                    </button>
                    <button
                      type="button"
                      onClick={() => updateSettings({ einkNavMode: "scroll" })}
                      className={`rounded-md px-3 py-1 font-medium ${
                        settings.einkNavMode === "scroll"
                          ? "bg-sky-500/20 text-sky-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {isEn ? "Scroll (No Motion)" : "滑动（无动画）"}
                    </button>
                  </div>
                </SettingRow>

                <SettingRow
                  title={
                    isEn
                      ? `Interface Zoom (${settings.uiZoom}%)`
                      : `界面整体放大 / 缩放（${settings.uiZoom}%）`
                  }
                  desc={
                    isEn
                      ? "Scale the entire app UI (75% - 200%) for phones, tablets, and desktops. Also accessible from the top bar zoom button or Ctrl+= / Ctrl+- / Ctrl+0."
                      : "整体缩放应用界面与正文比例（75% - 200%），适配手机、平板触控与桌面端。也可随时点击顶部栏缩放按钮或按 Ctrl+= / Ctrl+- / Ctrl+0 调节。"
                  }
                >
                  <div className="flex flex-col items-end gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={settings.uiZoom <= UI_ZOOM_MIN}
                        onClick={() =>
                          updateSettings({
                            uiZoom: stepUiZoom(settings.uiZoom, -10),
                          })
                        }
                        className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-sky-500/40 hover:text-sky-200 disabled:opacity-40"
                        title={isEn ? "Zoom out (-10%)" : "缩小 10%"}
                      >
                        −
                      </button>
                      <input
                        type="range"
                        min={UI_ZOOM_MIN}
                        max={UI_ZOOM_MAX}
                        step={5}
                        value={settings.uiZoom}
                        onChange={(e) =>
                          updateSettings({ uiZoom: Number(e.target.value) })
                        }
                        className="w-32 accent-sky-500 sm:w-36"
                      />
                      <button
                        type="button"
                        disabled={settings.uiZoom >= UI_ZOOM_MAX}
                        onClick={() =>
                          updateSettings({
                            uiZoom: stepUiZoom(settings.uiZoom, 10),
                          })
                        }
                        className="rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                        title={isEn ? "Zoom in (+10%)" : "放大 10%"}
                      >
                        +
                      </button>
                      <span className="w-11 text-right font-mono text-xs text-sky-300">
                        {settings.uiZoom}%
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      {UI_ZOOM_PRESETS.map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => updateSettings({ uiZoom: pct })}
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition ${
                            settings.uiZoom === pct
                              ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                              : "border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                      {settings.uiZoom !== UI_ZOOM_DEFAULT && (
                        <button
                          type="button"
                          onClick={() =>
                            updateSettings({ uiZoom: UI_ZOOM_DEFAULT })
                          }
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500/40 hover:text-sky-200"
                        >
                          {isEn ? "Reset" : "还原"}
                        </button>
                      )}
                    </div>
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Interface & Prose Font" : "界面与正文字体"}
                  desc={
                    isEn
                      ? "Choose a preset or pick directly from fonts scanned on your system."
                      : "可从推荐预设或自动扫描的本机系统字体中直接选择，实时生效。"
                  }
                >
                  <div className="flex w-full flex-col items-stretch gap-1.5 sm:w-auto sm:items-end">
                    <div className="flex w-full items-center gap-1.5 sm:w-auto">
                      <select
                        value={
                          settings.uiFontFamily === "custom" &&
                          settings.customUiFont &&
                          systemFonts.some((f) => f.family === settings.customUiFont)
                            ? `sys:${settings.customUiFont}`
                            : settings.uiFontFamily
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val.startsWith("sys:")) {
                            updateSettings({
                              uiFontFamily: "custom",
                              customUiFont: val.slice(4),
                            });
                          } else {
                            updateSettings({
                              uiFontFamily: val as UiFontPreset,
                            });
                          }
                        }}
                        className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-56 sm:flex-none"
                      >
                        <optgroup label={isEn ? "Presets" : "推荐预设"}>
                          {UI_FONT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {isEn ? opt.labelEn : opt.labelZh}
                            </option>
                          ))}
                        </optgroup>
                        {uiSelectFonts.length > 0 && (
                          <optgroup
                            label={
                              isEn
                                ? `Installed System Fonts (${uiSelectFonts.length})`
                                : `本机已安装字体（已扫描 ${uiSelectFonts.length} 款）`
                            }
                          >
                            {uiSelectFonts.map((f) => (
                              <option key={f.family} value={`sys:${f.family}`}>
                                {f.family}
                                {f.cjk ? " [中文]" : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          if (fontPickerTarget === "ui") {
                            setFontPickerTarget(null);
                          } else {
                            setFontPickerTarget("ui");
                            setFontFilter("all");
                            setFontQuery("");
                            if (systemFonts.length === 0) void scanFonts(false);
                          }
                        }}
                        className={`rounded-md border px-2 py-1.5 text-[11px] transition ${
                          fontPickerTarget === "ui"
                            ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                        title="按名称搜索并可视化预览本机所有字体"
                      >
                        {isEn ? "Browse" : "浏览本机"}
                      </button>
                      <button
                        type="button"
                        disabled={fontsLoading}
                        onClick={() => void scanFonts(true)}
                        className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300 disabled:opacity-40"
                        title={
                          isEn
                            ? "Rescan installed system fonts"
                            : "重新扫描系统已安装字体"
                        }
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${fontsLoading ? "animate-spin" : ""}`}
                        />
                      </button>
                    </div>
                    {settings.uiFontFamily === "custom" && (
                      <input
                        value={settings.customUiFont}
                        onChange={(e) =>
                          updateSettings({ customUiFont: e.target.value })
                        }
                        placeholder={
                          isEn
                            ? "e.g. HarmonyOS Sans SC, MiSans"
                            : "输入或从上方选择本机字体名，如 MiSans"
                        }
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-56"
                      />
                    )}
                    <div
                      className="max-w-full truncate text-[11px] text-slate-400 sm:max-w-[290px]"
                      style={{ fontFamily: resolveUiFontStack(settings) }}
                    >
                      {isEn
                        ? "Preview: The quick brown fox 12345"
                        : "预览：工欲善其事，必先利其器 Abc 123"}
                    </div>
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Code & Source Font" : "代码与源码等宽字体"}
                  desc={
                    isEn
                      ? "Applied to source mode, runnable code blocks, and inline code."
                      : "作用于纯源码模式、可运行代码块、行内代码及文本工具区。"
                  }
                >
                  <div className="flex w-full flex-col items-stretch gap-1.5 sm:w-auto sm:items-end">
                    <div className="flex w-full items-center gap-1.5 sm:w-auto">
                      <select
                        value={
                          settings.codeFontFamily === "custom" &&
                          settings.customCodeFont &&
                          systemFonts.some((f) => f.family === settings.customCodeFont)
                            ? `sys:${settings.customCodeFont}`
                            : settings.codeFontFamily
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val.startsWith("sys:")) {
                            updateSettings({
                              codeFontFamily: "custom",
                              customCodeFont: val.slice(4),
                            });
                          } else {
                            updateSettings({
                              codeFontFamily: val as CodeFontPreset,
                            });
                          }
                        }}
                        className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-56 sm:flex-none"
                      >
                        <optgroup label={isEn ? "Presets" : "推荐等宽预设"}>
                          {CODE_FONT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {isEn ? opt.labelEn : opt.labelZh}
                            </option>
                          ))}
                        </optgroup>
                        {codeSelectFonts.length > 0 && (
                          <optgroup
                            label={
                              isEn
                                ? `Installed System Fonts (${codeSelectFonts.length})`
                                : `本机已安装字体（等宽优先）`
                            }
                          >
                            {codeSelectFonts.map((f) => (
                              <option key={f.family} value={`sys:${f.family}`}>
                                {f.family}
                                {f.monospace ? " [等宽]" : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          if (fontPickerTarget === "code") {
                            setFontPickerTarget(null);
                          } else {
                            setFontPickerTarget("code");
                            setFontFilter("mono");
                            setFontQuery("");
                            if (systemFonts.length === 0) void scanFonts(false);
                          }
                        }}
                        className={`rounded-md border px-2 py-1.5 text-[11px] transition ${
                          fontPickerTarget === "code"
                            ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                        title="按名称搜索并可视化预览本机等宽字体"
                      >
                        {isEn ? "Browse" : "浏览本机"}
                      </button>
                    </div>
                    {settings.codeFontFamily === "custom" && (
                      <input
                        value={settings.customCodeFont}
                        onChange={(e) =>
                          updateSettings({ customCodeFont: e.target.value })
                        }
                        placeholder={
                          isEn
                            ? "e.g. Maple Mono, Iosevka"
                            : "输入或从上方选择等宽字体名，如 Ubuntu Sans Mono"
                        }
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-56"
                      />
                    )}
                    <div
                      className="max-w-full truncate text-[11px] text-sky-300/90 sm:max-w-[290px]"
                      style={{ fontFamily: resolveCodeFontStack(settings) }}
                    >
                      fn main() =&gt; 0x2A != 42
                    </div>
                  </div>
                </SettingRow>

                {/* Visual Searchable System Font Picker Panel */}
                {fontPickerTarget && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-200">
                          {fontPickerTarget === "ui"
                            ? isEn
                              ? "Pick System Font (Interface & Prose)"
                              : "选择本机字体（界面与正文）"
                            : isEn
                              ? "Pick System Font (Code & Monospace)"
                              : "选择本机字体（代码与源码）"}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                          {filteredSystemFonts.length} / {systemFonts.length}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        {(
                          [
                            ["all", isEn ? "All" : "全部"],
                            ["cjk", isEn ? "CJK" : "支持中文"],
                            ["mono", isEn ? "Mono" : "等宽"],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setFontFilter(mode)}
                            className={`rounded px-2 py-0.5 text-[11px] transition ${
                              fontFilter === mode
                                ? "bg-sky-500/20 text-sky-300"
                                : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setFontPickerTarget(null)}
                          className="ml-1 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                      <input
                        value={fontQuery}
                        onChange={(e) => setFontQuery(e.target.value)}
                        placeholder={
                          isEn
                            ? "Search installed fonts..."
                            : "搜索本机字体名，如 MiSans、Noto、Ubuntu、Mono、Kai..."
                        }
                        className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-8 pr-3 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                    </div>

                    {fontsError && (
                      <div className="text-[11px] text-rose-400">{fontsError}</div>
                    )}

                    <div className="max-h-52 overflow-y-auto divide-y divide-slate-800/60 rounded-lg border border-slate-800 bg-slate-900/50">
                      {fontsLoading ? (
                        <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>正在扫描系统字体...</span>
                        </div>
                      ) : filteredSystemFonts.length === 0 ? (
                        <div className="py-6 text-center text-xs text-slate-500">
                          {systemFonts.length === 0
                            ? "未扫描到系统字体（请确认已重启桌面端 Tauri 后端）"
                            : "没有匹配的字体，试试切换「全部」或清空关键词"}
                        </div>
                      ) : (
                        filteredSystemFonts.slice(0, 150).map((f) => {
                          const isSelected =
                            fontPickerTarget === "ui"
                              ? settings.uiFontFamily === "custom" &&
                                settings.customUiFont === f.family
                              : settings.codeFontFamily === "custom" &&
                                settings.customCodeFont === f.family;
                          return (
                            <button
                              key={f.family}
                              type="button"
                              onClick={() => {
                                if (fontPickerTarget === "ui") {
                                  updateSettings({
                                    uiFontFamily: "custom",
                                    customUiFont: f.family,
                                  });
                                } else {
                                  updateSettings({
                                    codeFontFamily: "custom",
                                    customCodeFont: f.family,
                                  });
                                }
                              }}
                              className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition ${
                                isSelected
                                  ? "bg-sky-500/15 text-sky-200"
                                  : "text-slate-200 hover:bg-slate-800/70"
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 text-xs font-medium">
                                  <span className="truncate">{f.family}</span>
                                  {f.cjk && (
                                    <span className="rounded bg-emerald-500/15 px-1 py-0.2 text-[9px] text-emerald-300">
                                      中文
                                    </span>
                                  )}
                                  {f.monospace && (
                                    <span className="rounded bg-sky-500/15 px-1 py-0.2 text-[9px] text-sky-300">
                                      等宽
                                    </span>
                                  )}
                                </div>
                                <div
                                  className="mt-0.5 truncate text-[12px] text-slate-400"
                                  style={{ fontFamily: `"${f.family}", sans-serif` }}
                                >
                                  {fontPickerTarget === "code"
                                    ? "const sum = (a, b) => a + b; // 0123456789"
                                    : "工欲善其事，必先利其器 · DocRun 2026"}
                                </div>
                              </div>
                              {isSelected && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                <SettingRow
                  title={isEn ? `Font Size (${settings.fontSize}px)` : `正文字号（${settings.fontSize}px）`}
                  desc={isEn ? "Adjust body font size in the editor." : "实时调整编辑器正文字体大小（13px - 22px）。"}
                >
                  <input
                    type="range"
                    min={13}
                    max={22}
                    step={1}
                    value={settings.fontSize}
                    onChange={(e) =>
                      updateSettings({ fontSize: Number(e.target.value) })
                    }
                    className="w-36 accent-sky-500"
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? `Line Height (${settings.lineHeight})` : `正文行高（${settings.lineHeight}）`}
                  desc={isEn ? "Control vertical breathing room between lines." : "控制段落行间距，护眼阅读推荐 1.75 - 1.9。"}
                >
                  <input
                    type="range"
                    min={1.45}
                    max={2.1}
                    step={0.05}
                    value={settings.lineHeight}
                    onChange={(e) =>
                      updateSettings({
                        lineHeight: Number(Number(e.target.value).toFixed(2)),
                      })
                    }
                    className="w-36 accent-sky-500"
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Editor Column Width" : "正文最大栏宽"}
                  desc={isEn ? "Keep lines comfortable to scan on wide monitors." : "在宽屏显示器上控制正文阅读宽度。"}
                >
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5">
                    {(
                      [
                        ["narrow", isEn ? "Narrow" : "窄栏"],
                        ["standard", isEn ? "Standard" : "标准"],
                        ["wide", isEn ? "Wide" : "宽幅"],
                        ["full", isEn ? "Full" : "铺满"],
                      ] as [ContentWidthMode, string][]
                    ).map(([w, label]) => (
                      <button
                        key={w}
                        type="button"
                        onClick={() => updateSettings({ contentWidth: w })}
                        className={`rounded-md px-2.5 py-1 text-xs transition ${
                          settings.contentWidth === w
                            ? "bg-sky-500/20 font-medium text-sky-300"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Prose Font Family" : "正文字体风格"}
                  desc={isEn ? "Switch between clean sans-serif, book serif, or monospace." : "切换现代无衬线、书籍衬线或等宽排版。"}
                >
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5">
                    {(
                      [
                        ["sans", isEn ? "Sans" : "无衬线"],
                        ["serif", isEn ? "Serif" : "衬线"],
                        ["mono", isEn ? "Mono" : "等宽"],
                      ] as [ProseFontFamily, string][]
                    ).map(([f, label]) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => updateSettings({ fontFamily: f })}
                        className={`rounded-md px-2.5 py-1 text-xs transition ${
                          settings.fontFamily === f
                            ? "bg-sky-500/20 font-medium text-sky-300"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </SettingRow>
              </div>
            )}

            {/* TAB 3: EDITOR */}
            {tab === "editor" && (
              <div className="space-y-5">
                <SettingRow
                  title={isEn ? "Auto-Save Notes" : "自动保存笔记"}
                  desc={
                    isEn
                      ? "Automatically flush changes to disk via the background worker."
                      : "开启后编辑停顿自动写入磁盘；关闭后仅在按 Ctrl+S 时保存。"
                  }
                >
                  <ToggleSwitch
                    checked={settings.autoSave}
                    onChange={(v) => updateSettings({ autoSave: v })}
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Auto-Save Delay" : "自动保存防抖延迟"}
                  desc={
                    isEn
                      ? "Wait duration after typing stops before saving."
                      : "停止输入后等待多久触发后台写入。"
                  }
                >
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5">
                    {[300, 800, 2000].map((ms) => (
                      <button
                        key={ms}
                        type="button"
                        onClick={() => updateSettings({ autoSaveDelayMs: ms })}
                        className={`rounded-md px-2.5 py-1 font-mono text-xs transition ${
                          settings.autoSaveDelayMs === ms
                            ? "bg-sky-500/20 font-medium text-sky-300"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {ms}ms
                      </button>
                    ))}
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Tab Indent Width" : "缩进宽度（空格）"}
                  desc={isEn ? "Spaces used for indentation in source/code mode." : "源码与列表缩进使用的空格数。"}
                >
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5">
                    {([2, 4] as const).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => updateSettings({ tabSize: sz })}
                        className={`rounded-md px-3 py-1 font-mono text-xs transition ${
                          settings.tabSize === sz
                            ? "bg-sky-500/20 font-medium text-sky-300"
                            : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {sz}
                      </button>
                    ))}
                  </div>
                </SettingRow>

                <SettingRow
                  title={isEn ? "Daily Notes Folder" : "学习日记默认目录"}
                  desc={isEn ? "Folder inside your Vault for Daily Notes." : "点击「日记」时自动创建 YYYY-MM-DD.md 的相对目录。"}
                >
                  <input
                    type="text"
                    value={settings.dailyDir}
                    onChange={(e) =>
                      updateSettings({
                        dailyDir: e.target.value.replace(/^\/+|\/+$/g, "") || "daily",
                      })
                    }
                    className="w-36 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Web Clippings Folder" : "网页剪藏默认目录"}
                  desc={isEn ? "Target folder when clipping Reader articles to Vault." : "右侧阅读器「整理到本地」保存剪藏笔记的目录。"}
                >
                  <input
                    type="text"
                    value={settings.clippingsDir}
                    onChange={(e) =>
                      updateSettings({
                        clippingsDir:
                          e.target.value.replace(/^\/+|\/+$/g, "") || "clippings",
                      })
                    }
                    className="w-36 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                  />
                </SettingRow>
              </div>
            )}

            {/* TAB 4: SYNC & BACKUP */}
            {tab === "sync" && (
              <div className="space-y-5">
                {/* 1. Cloud Sync Service (Single Exclusive Provider) */}
                <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-slate-100">
                      <Cloud className="h-4 w-4 text-sky-400" />
                      <span>
                        {isEn
                          ? "Cloud Sync Service (Single Provider)"
                          : "云同步服务（单选一个同步商）"}
                      </span>
                    </div>
                    <span className="rounded-full bg-slate-800/80 px-2.5 py-0.5 text-[10px] text-slate-300">
                      {settings.syncProvider === "baidu"
                        ? isEn
                          ? "Active: Baidu Netdisk"
                          : "当前启用：百度网盘"
                        : settings.syncProvider === "webdav"
                          ? isEn
                            ? "Active: WebDAV"
                            : "当前启用：WebDAV"
                          : settings.syncProvider === "s3"
                            ? isEn
                              ? "Active: S3 / R2"
                              : "当前启用：S3 / R2"
                            : settings.syncProvider === "git"
                              ? isEn
                                ? "Active: Git"
                                : "当前启用：Git 仓库"
                              : isEn
                                ? "Local Only"
                                : "当前：仅本地存储"}
                    </span>
                  </div>

                  {/* Single-Choice Provider Selector */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                    {(
                      [
                        {
                          id: "none" as SyncProviderId,
                          label: isEn ? "Disabled" : "未启用",
                          sub: isEn ? "Local only" : "仅本地磁盘",
                          ready: false,
                          icon: <CloudOff className="h-3.5 w-3.5" />,
                        },
                        {
                          id: "baidu" as SyncProviderId,
                          label: isEn ? "Baidu Netdisk" : "百度网盘",
                          sub: isBaiduLoggedIn
                            ? baiduUser
                              ? baiduUser.netdisk_name || baiduUser.baidu_name
                              : "已授权"
                            : "官方 OAuth",
                          ready: isBaiduLoggedIn,
                          icon: <Cloud className="h-3.5 w-3.5" />,
                        },
                        {
                          id: "webdav" as SyncProviderId,
                          label: "WebDAV",
                          sub: webdavConfig.endpoint_url.trim()
                            ? "已配置"
                            : "坚果云 / Alist",
                          ready: Boolean(webdavConfig.endpoint_url.trim()),
                          icon: <UploadCloud className="h-3.5 w-3.5" />,
                        },
                        {
                          id: "s3" as SyncProviderId,
                          label: "S3 / R2",
                          sub: isS3Configured
                            ? `s3://${s3Config.bucket.trim()}`
                            : "R2 / OSS / MinIO",
                          ready: isS3Configured,
                          icon: <Database className="h-3.5 w-3.5" />,
                        },
                        {
                          id: "git" as SyncProviderId,
                          label: isEn ? "Git Repo" : "Git 仓库",
                          sub: gitStatus?.remote_url
                            ? "已关联远程"
                            : gitStatus?.is_repo
                              ? "本地仓库"
                              : "GitHub / Gitee",
                          ready: Boolean(gitStatus?.is_repo),
                          icon: <GitBranch className="h-3.5 w-3.5" />,
                        },
                      ] as const
                    ).map((opt) => {
                      const active = settings.syncProvider === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateSettings({ syncProvider: opt.id })}
                          className={`flex flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition ${
                            active
                              ? "border-sky-500/70 bg-sky-500/15 text-sky-200 ring-1 ring-sky-500/30"
                              : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:bg-slate-900/70"
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-1">
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                              {opt.icon}
                              <span>{opt.label}</span>
                            </span>
                            {opt.ready && (
                              <span
                                className="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
                                title="已连接/已配置"
                              />
                            )}
                          </div>
                          <span className="w-full truncate text-[10px] text-slate-400">
                            {opt.sub}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Provider Panel: NONE */}
                  {settings.syncProvider === "none" && (
                    <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/50 px-4 py-4 text-center text-[11px] leading-relaxed text-slate-400">
                      {isEn
                        ? "Cloud sync is currently off. Notes stay 100% local in your Vault folder. Choose one provider above (Baidu Netdisk, WebDAV, or Git) to enable bidirectional sync."
                        : "当前未开启云同步，所有笔记以标准 Markdown 文件保存在本地目录。点击上方任一同步商即可开启跨端双向同步（同一时间仅启用一个同步商，避免多云并发冲突）。"}
                    </div>
                  )}

                  {/* Conflict / Version Strategy + Auto-Sync Schedule */}
                  {settings.syncProvider !== "none" && (
                    <div className="space-y-2.5 rounded-lg border border-slate-800/80 bg-slate-950/45 px-3 py-2.5">
                      {(settings.syncProvider === "baidu" ||
                        settings.syncProvider === "webdav" ||
                        settings.syncProvider === "s3") && (
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-slate-200">
                              {isEn ? "Version Conflict Strategy" : "双端版本冲突策略"}
                            </div>
                            <p className="mt-0.5 text-[10px] leading-relaxed text-slate-400">
                              {settings.syncConflictStrategy === "newest_wins"
                                ? isEn
                                  ? "Newer timestamp wins (RSS/ebook progress merges automatically); deletions propagate safely (notes move to Trash) and overwritten notes archive to History."
                                  : "按最新修改时间自动更新（RSS/阅读进度与批注智能合并），删除与重命名双向同步（笔记安全移入回收站），旧版自动存入「历史版本」。"
                                : isEn
                                  ? "Keeps a .conflict copy alongside the note when both sides diverge (internal JSON metadata still merges automatically)."
                                  : "双端同时修改同一篇笔记时额外保存 conflict 副本供手动对比（RSS / 阅读进度与批注仍自动智能合并）。"}
                            </p>
                          </div>
                          <div className="inline-flex shrink-0 self-start rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px] sm:self-center">
                            <button
                              type="button"
                              onClick={() =>
                                updateSettings({
                                  syncConflictStrategy: "newest_wins",
                                })
                              }
                              className={`rounded-md px-2.5 py-1 font-medium transition ${
                                settings.syncConflictStrategy === "newest_wins"
                                  ? "bg-sky-500/20 text-sky-300"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              {isEn ? "Newest Wins" : "按最新时间覆盖"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateSettings({
                                  syncConflictStrategy: "keep_conflict",
                                })
                              }
                              className={`rounded-md px-2.5 py-1 font-medium transition ${
                                settings.syncConflictStrategy === "keep_conflict"
                                  ? "bg-sky-500/20 text-sky-300"
                                  : "text-slate-400 hover:text-slate-200"
                              }`}
                            >
                              {isEn ? "Keep Copy" : "保留冲突副本"}
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                            <input
                              type="checkbox"
                              checked={settings.autoSyncOnOpen}
                              onChange={(e) =>
                                updateSettings({ autoSyncOnOpen: e.target.checked })
                              }
                              className="h-3.5 w-3.5 accent-sky-500"
                            />
                            <span>{isEn ? "Auto-sync on launch" : "打开应用自动同步"}</span>
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                            <input
                              type="checkbox"
                              checked={settings.autoSyncAfterSave}
                              onChange={(e) =>
                                updateSettings({
                                  autoSyncAfterSave: e.target.checked,
                                })
                              }
                              className="h-3.5 w-3.5 accent-sky-500"
                            />
                            <span>{isEn ? "Auto-sync after save" : "保存后静默同步"}</span>
                          </label>
                          {(settings.syncProvider === "baidu" ||
                            settings.syncProvider === "webdav" ||
                            settings.syncProvider === "s3") && (
                            <label
                              className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300"
                              title={
                                isEn
                                  ? "Every sync automatically scans for unreferenced orphan images after syncing notes. Enable this to auto-delete confirmed dead orphans locally and on the cloud (trash-referenced & freshly pasted images are always protected)."
                                  : "每次同步完成后都会自动扫描孤儿图片；关闭本项时仅扫描提醒不删除，开启后将自动清理彻底孤立图片并同步从云端删除（回收站引用与刚粘贴的图片始终受保护）。"
                              }
                            >
                              <input
                                type="checkbox"
                                checked={settings.autoCleanOrphansOnSync}
                                onChange={(e) =>
                                  updateSettings({
                                    autoCleanOrphansOnSync: e.target.checked,
                                  })
                                }
                                className="h-3.5 w-3.5 accent-amber-500"
                              />
                              <span>
                                {isEn
                                  ? "Auto-clean dead orphans on sync"
                                  : "同步时自动清理孤儿图片（含云端）"}
                              </span>
                            </label>
                          )}
                        </div>
                        <div className="inline-flex items-center gap-1.5 text-slate-400">
                          <span className="text-[10px]">
                            {isEn ? "Background interval:" : "定时同步："}
                          </span>
                          <div className="inline-flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[10px]">
                            {[
                              { mins: 0, label: isEn ? "Off" : "关闭" },
                              { mins: 5, label: "5m" },
                              { mins: 10, label: "10m" },
                              { mins: 30, label: "30m" },
                            ].map((item) => (
                              <button
                                key={item.mins}
                                type="button"
                                onClick={() =>
                                  updateSettings({ autoSyncIntervalMins: item.mins })
                                }
                                className={`rounded px-2 py-0.5 font-medium transition ${
                                  settings.autoSyncIntervalMins === item.mins
                                    ? "bg-sky-500/20 text-sky-300"
                                    : "text-slate-400 hover:text-slate-200"
                                }`}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      {/* Optional Client-Side E2EE Encryption Passphrase + Local Encrypted Secrets Status */}
                      {settings.syncProvider !== "git" && (
                        <div className="mt-2.5 flex flex-col gap-1.5 border-t border-slate-800/80 pt-2.5 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 font-medium text-slate-200">
                              <span>
                                {isEn
                                  ? "End-to-End Encryption (AES-256-GCM)"
                                  : "云端端到端加密同步（E2EE · AES-256-GCM）"}
                              </span>
                              {e2eePassphrase.trim() && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                  {isEn ? "Enabled" : "已启用"}
                                </span>
                              )}
                            </div>
                            <p className="text-[10px] text-slate-400">
                              {isEn
                                ? "Optional passphrase. Encrypts notes & metadata locally before upload; leave empty for plain sync. All credentials are stored encrypted in app-local vault."
                                : "留空则明文同步；填入口令后所有笔记与附件均在本地 AES-256-GCM 加密后上传云端（多端需填相同口令，云端密钥与口令均加密存于本机凭据库）。"}
                            </p>
                          </div>
                          <input
                            type="password"
                            value={e2eePassphrase}
                            onChange={(e) => {
                              const v = e.target.value;
                              setE2eePassphrase(v);
                              void saveSecret(SECRET_KEYS.SYNC_E2EE_PASSPHRASE, v);
                            }}
                            placeholder={isEn ? "Optional E2EE passphrase..." : "可选：输入 E2EE 加密口令（留空关闭）"}
                            className="w-full shrink-0 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-100 outline-none focus:border-emerald-500 sm:w-56"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Provider Panel: BAIDU NETDISK */}
                  {settings.syncProvider === "baidu" && (
                    <div className="space-y-3 rounded-lg border border-slate-800/90 bg-slate-950/40 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-medium text-slate-100">
                          <span>
                            {isEn
                              ? "Baidu Netdisk (Official OpenAPI)"
                              : "百度网盘配置（官方开放平台 OAuth 2.0）"}
                          </span>
                          {isBaiduLoggedIn && (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300 ring-1 ring-emerald-500/30">
                              {baiduUser
                                ? baiduUser.netdisk_name || baiduUser.baidu_name
                                : "已授权"}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {isBaiduLoggedIn && (
                            <button
                              type="button"
                              onClick={() => setBaiduEditCreds((v) => !v)}
                              className="rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                            >
                              {baiduEditCreds ? "收起凭证" : "编辑 AppKey"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              void openExternalUrl(
                                "https://pan.baidu.com/union/console/applist"
                              )
                            }
                            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-sky-400 hover:bg-slate-800"
                            title="前往百度网盘开放平台控制台管理应用"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>{isEn ? "Console" : "开放平台控制台"}</span>
                          </button>
                          {isBaiduLoggedIn && (
                            <button
                              type="button"
                              onClick={handleBaiduUnbind}
                              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                              title="退出当前百度网盘 OAuth 授权"
                            >
                              <LogOut className="h-3 w-3" />
                              <span>{isEn ? "Sign Out" : "退出授权"}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Logged-out Primary CTA: Zero-Config 1-Click Login via docrun.ink + Collapsible Custom AppKey */}
                      {!isBaiduLoggedIn && (
                        <div className="space-y-3">
                          <div className="space-y-2 rounded-lg border border-sky-500/25 bg-sky-500/5 p-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={baiduBusy}
                                onClick={() => void handleBaiduRelayLogin()}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-40"
                              >
                                {baiduBusy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <LogIn className="h-3.5 w-3.5" />
                                )}
                                <span>
                                  {isEn
                                    ? "Sign in with Baidu Netdisk (1-Click)"
                                    : "一键登录百度网盘（docrun.ink 免配置）"}
                                </span>
                              </button>
                            </div>
                            <p className="text-[10px] leading-relaxed text-slate-400">
                              在应用内置安全窗口中完成百度官方授权，无需填写 AppKey / SecretKey，授权完成后自动关窗并支持 10 年自动续期（所有笔记数据直连百度网盘，不经过 docrun.ink）。
                            </p>
                          </div>

                          {/* Collapsible Custom Developer AppKey / SecretKey Section */}
                          <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
                            <button
                              type="button"
                              onClick={() => setBaiduShowCustomApp((v) => !v)}
                              className="flex w-full items-center justify-between text-[11px] text-slate-400 hover:text-slate-200"
                            >
                              <span>
                                {isEn
                                  ? "Advanced: Use Own Developer AppKey / Device Code QR"
                                  : "高级选项：使用自己的百度开放平台 AppKey（支持设备码扫码 / 窗口 OOB）"}
                              </span>
                              <ChevronDown
                                className={`h-3.5 w-3.5 transition-transform ${
                                  baiduShowCustomApp ? "rotate-180" : ""
                                }`}
                              />
                            </button>

                            {baiduShowCustomApp && (
                              <div className="mt-2.5 space-y-2.5 border-t border-slate-800/70 pt-2.5">
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                  <input
                                    type="text"
                                    value={baiduConfig.app_key}
                                    onChange={(e) =>
                                      updateBaiduField({ app_key: e.target.value })
                                    }
                                    placeholder="AppKey（开放平台应用详情获取）"
                                    className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                                  />
                                  <input
                                    type="password"
                                    value={baiduConfig.secret_key}
                                    onChange={(e) =>
                                      updateBaiduField({ secret_key: e.target.value })
                                    }
                                    placeholder="SecretKey（可选：填后支持扫码与续期）"
                                    className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                                  />
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={baiduBusy || !effectiveBaiduAppKey}
                                    onClick={() => void handleBaiduOAuthWindowLogin()}
                                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30 disabled:opacity-40"
                                  >
                                    <LogIn className="h-3.5 w-3.5" />
                                    <span>内置窗口授权 (OOB)</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={
                                      baiduBusy ||
                                      !effectiveBaiduAppKey ||
                                      !hasEffectiveBaiduSecret
                                    }
                                    onClick={() => void handleBaiduStartDeviceCode()}
                                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                                  >
                                    <QrCode className="h-3.5 w-3.5" />
                                    <span>手机扫码授权（设备码）</span>
                                  </button>
                                </div>

                                {baiduDeviceCode && (
                                  <div className="flex flex-col items-start gap-3 rounded-lg border border-slate-800 bg-slate-950/90 p-3 sm:flex-row sm:items-center">
                                    <div className="shrink-0 rounded-lg bg-white p-2">
                                      {baiduDeviceQrMatrix ? (
                                        <svg
                                          width={128}
                                          height={128}
                                          viewBox={`0 0 ${baiduDeviceQrMatrix.length} ${baiduDeviceQrMatrix.length}`}
                                          shapeRendering="crispEdges"
                                        >
                                          {baiduDeviceQrMatrix.map((row, rIdx) =>
                                            row.map((dark, cIdx) =>
                                              dark ? (
                                                <rect
                                                  key={`${rIdx}-${cIdx}`}
                                                  x={cIdx}
                                                  y={rIdx}
                                                  width={1}
                                                  height={1}
                                                  fill="#000000"
                                                />
                                              ) : null
                                            )
                                          )}
                                        </svg>
                                      ) : baiduDeviceCode.qrcode_url ? (
                                        <img
                                          src={baiduDeviceCode.qrcode_url}
                                          alt="百度网盘授权二维码"
                                          className="h-32 w-32"
                                        />
                                      ) : null}
                                    </div>
                                    <div className="min-w-0 flex-1 space-y-1.5 text-[11px]">
                                      <div className="flex items-center gap-2 font-medium text-slate-200">
                                        <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                                        <span>等待手机扫码确认（剩余 {baiduDeviceRemain} 秒）</span>
                                      </div>
                                      <p className="text-slate-400">
                                        用百度网盘 App / 百度 App / 微信扫码，或访问{" "}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void openExternalUrl(
                                              baiduDeviceCode.verification_url
                                            )
                                          }
                                          className="font-mono text-sky-400 underline"
                                        >
                                          {baiduDeviceCode.verification_url}
                                        </button>{" "}
                                        输入用户码：
                                      </p>
                                      <div className="flex items-center gap-2">
                                        <code className="rounded bg-slate-900 px-2.5 py-1 font-mono text-sm font-bold tracking-widest text-amber-300 ring-1 ring-slate-700">
                                          {baiduDeviceCode.user_code}
                                        </code>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setBaiduDeviceCode(null);
                                            setBaiduDeviceRemain(0);
                                          }}
                                          className="rounded px-2 py-1 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                                        >
                                          取消扫码
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                )}

                                {/* Manual OOB Code Paste */}
                                <div className="border-t border-slate-800/70 pt-2">
                                  <button
                                    type="button"
                                    onClick={() => setBaiduShowManualCode((v) => !v)}
                                    className="flex w-full items-center justify-between text-[11px] text-slate-500 hover:text-slate-300"
                                  >
                                    <span>备用：系统浏览器手动粘贴授权码 (code)</span>
                                    <ChevronDown
                                      className={`h-3.5 w-3.5 transition-transform ${
                                        baiduShowManualCode ? "rotate-180" : ""
                                      }`}
                                    />
                                  </button>
                                  {baiduShowManualCode && (
                                    <div className="mt-2 flex flex-wrap items-center gap-2">
                                      <button
                                        type="button"
                                        disabled={baiduBusy || !effectiveBaiduAppKey}
                                        onClick={() => void handleBaiduOpenAuth()}
                                        className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-sky-300 hover:bg-sky-500/25 disabled:opacity-40"
                                      >
                                        <KeyRound className="h-3.5 w-3.5" />
                                        <span>1. 打开授权页</span>
                                      </button>
                                      <input
                                        type="text"
                                        value={baiduAuthCode}
                                        onChange={(e) => setBaiduAuthCode(e.target.value)}
                                        placeholder="粘贴授权码 (code)..."
                                        className="min-w-[140px] flex-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        disabled={
                                          baiduBusy ||
                                          !effectiveBaiduAppKey ||
                                          !hasEffectiveBaiduSecret ||
                                          !baiduAuthCode.trim()
                                        }
                                        onClick={() => void handleBaiduBindCode()}
                                        className="rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                                      >
                                        {baiduBusy ? "换取中..." : "2. 换取 Token"}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Optional Custom AppKey Editor when already logged in */}
                      {isBaiduLoggedIn && baiduEditCreds && (
                        <div className="grid grid-cols-1 gap-2 rounded-lg border border-slate-800/80 bg-slate-950/60 p-2.5 sm:grid-cols-2">
                          <input
                            type="text"
                            value={baiduConfig.app_key}
                            onChange={(e) =>
                              updateBaiduField({ app_key: e.target.value })
                            }
                            placeholder="自定义 AppKey（留空走 docrun.ink 中转）"
                            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                          />
                          <input
                            type="password"
                            value={baiduConfig.secret_key}
                            onChange={(e) =>
                              updateBaiduField({ secret_key: e.target.value })
                            }
                            placeholder="自定义 SecretKey（留空走 docrun.ink 中转）"
                            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                      )}

                      {/* Logged-in Account Info, Quota Bar & Sync Controls */}
                      {isBaiduLoggedIn && (
                        <div className="space-y-3">
                          {baiduUser && (
                            <div className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px] text-slate-300">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span>
                                  已授权账号：
                                  <strong className="text-sky-300">
                                    {baiduUser.netdisk_name || baiduUser.baidu_name}
                                  </strong>
                                </span>
                                {baiduUser.total_bytes > 0 && (
                                  <span className="font-mono text-[10px] text-slate-400">
                                    已用 {(baiduUser.used_bytes / (1024 ** 3)).toFixed(1)} GB / 共{" "}
                                    {(baiduUser.total_bytes / (1024 ** 3)).toFixed(0)} GB
                                  </span>
                                )}
                              </div>
                              {baiduUser.total_bytes > 0 && (
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                                  <div
                                    className="h-full rounded-full bg-sky-500"
                                    style={{
                                      width: `${Math.min(
                                        100,
                                        Math.max(
                                          2,
                                          (baiduUser.used_bytes / baiduUser.total_bytes) * 100
                                        )
                                      ).toFixed(1)}%`,
                                    }}
                                  />
                                </div>
                              )}
                            </div>
                          )}

                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <span className="shrink-0 text-[11px] text-slate-400">
                                网盘目录
                              </span>
                              <input
                                type="text"
                                value={baiduConfig.remote_root}
                                onChange={(e) =>
                                  updateBaiduField({ remote_root: e.target.value })
                                }
                                placeholder="/apps/<应用名称>/Vault"
                                className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                              />
                            </div>
                            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                              <input
                                type="checkbox"
                                checked={baiduConfig.sync_ebook_files}
                                onChange={(e) =>
                                  updateBaiduField({
                                    sync_ebook_files: e.target.checked,
                                  })
                                }
                                className="h-3.5 w-3.5 accent-sky-500"
                              />
                              <span>同步电子书原文件</span>
                            </label>
                          </div>

                          <p className="text-[10px] text-slate-500">
                            目录须与百度开放平台应用名称大小写一致（如应用名为{" "}
                            <code className="font-mono">docrun</code>，请填{" "}
                            <code className="font-mono">/apps/docrun/Vault</code>）。授权完成后也可直接点主界面顶栏「云同步」一键同步。
                          </p>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={baiduBusy || !baiduConfig.remote_root.trim()}
                              onClick={() => void handleBaiduSync()}
                              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-40"
                            >
                              {baiduBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                              )}
                              <span>{isEn ? "Sync Now" : "立即双向同步"}</span>
                            </button>
                            <button
                              type="button"
                              disabled={baiduBusy}
                              onClick={() => void handleBaiduTest()}
                              className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                            >
                              {isEn ? "Test & Quota" : "测试连接 / 查容量"}
                            </button>
                            <button
                              type="button"
                              disabled={baiduBusy}
                              onClick={() =>
                                void (effectiveBaiduAppKey
                                  ? handleBaiduOAuthWindowLogin()
                                  : handleBaiduRelayLogin())
                              }
                              className="rounded-md px-2 py-1.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                            >
                              {isEn ? "Re-authorize" : "重新授权"}
                            </button>
                            {baiduConfig.expires_at_unix > 0 && (
                              <span className="ml-auto text-[10px] text-slate-500">
                                {baiduConfig.refresh_token
                                  ? `自动续期 · 到期 ${formatUnix(baiduConfig.expires_at_unix)}`
                                  : `简化模式 · 到期 ${formatUnix(baiduConfig.expires_at_unix)}`}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {baiduLog && (
                        <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                          {baiduLog}
                        </pre>
                      )}
                    </div>
                  )}

                  {/* Provider Panel: WEBDAV */}
                  {settings.syncProvider === "webdav" && (
                    <div className="space-y-3 rounded-lg border border-slate-800/90 bg-slate-950/40 p-3.5">
                      <div className="font-medium text-slate-100">
                        {isEn
                          ? "WebDAV Server (Jianguoyun / Nextcloud / Alist)"
                          : "WebDAV 配置（坚果云 / Nextcloud / Alist）"}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {isEn
                          ? "Bidirectionally syncs Markdown notes, assets, RSS feeds, and ebook progress/annotations using your version strategy above."
                          : "自动双向同步 Markdown 笔记、图片附件、RSS 订阅与电子书阅读进度/批注；默认按最新修改时间戳自动更新，旧版自动存入本机历史记录。"}
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          type="url"
                          value={webdavConfig.endpoint_url}
                          onChange={(e) =>
                            updateWebdavField({ endpoint_url: e.target.value })
                          }
                          placeholder="https://dav.jianguoyun.com/dav/"
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                        <input
                          type="text"
                          value={webdavConfig.remote_root}
                          onChange={(e) =>
                            updateWebdavField({ remote_root: e.target.value })
                          }
                          placeholder="远程子目录（如 DocRunVault）"
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                        <input
                          type="text"
                          value={webdavConfig.username}
                          onChange={(e) =>
                            updateWebdavField({ username: e.target.value })
                          }
                          placeholder={isEn ? "Username / Email" : "用户名 / 邮箱"}
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                        <input
                          type="password"
                          value={webdavConfig.password}
                          onChange={(e) =>
                            updateWebdavField({ password: e.target.value })
                          }
                          placeholder={isEn ? "App Password" : "应用专用密码"}
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={webdavBusy || !webdavConfig.endpoint_url.trim()}
                            onClick={() => void handleWebdavSync()}
                            className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-40"
                          >
                            {webdavBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3.5 w-3.5" />
                            )}
                            <span>{isEn ? "Sync Now" : "立即双向同步"}</span>
                          </button>
                          <button
                            type="button"
                            disabled={webdavBusy || !webdavConfig.endpoint_url.trim()}
                            onClick={() => void handleWebdavTest()}
                            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                          >
                            {isEn ? "Test Connection" : "测试连接"}
                          </button>
                        </div>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                          <input
                            type="checkbox"
                            checked={Boolean(webdavConfig.sync_ebook_files)}
                            onChange={(e) =>
                              updateWebdavField({
                                sync_ebook_files: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 accent-sky-500"
                          />
                          <span>同步电子书原文件</span>
                        </label>
                      </div>
                      {webdavLog && (
                        <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                          {webdavLog}
                        </pre>
                      )}
                    </div>
                  )}

                  {/* Provider Panel: S3 / R2 */}
                  {settings.syncProvider === "s3" && (
                    <div className="space-y-3 rounded-lg border border-slate-800/90 bg-slate-950/40 p-3.5">
                      <div className="font-medium text-slate-100">
                        {isEn
                          ? "S3-Compatible Bidirectional Sync (R2 / AWS S3 / OSS / MinIO)"
                          : "S3 兼容对象存储双向同步（Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / MinIO）"}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {isEn
                          ? "Incrementally syncs Markdown notes, assets, RSS feeds, and ebook progress/annotations using x-amz-meta-mtime timestamps (shared credentials with S3 Backup, isolated sync prefix)."
                          : "基于 ETag / MD5 与对象时间戳（x-amz-meta-mtime）双向增量同步笔记、图片附件、RSS 与阅读进度；与「多端备份」共用 S3 密钥，但使用独立的同步目录前缀互不干扰。"}
                      </p>

                      {/* Quick Provider Presets */}
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className="text-slate-500">快速预设：</span>
                        {(
                          [
                            {
                              label: "Cloudflare R2",
                              region: "auto",
                              force_path_style: true,
                            },
                            {
                              label: "MinIO / 自建",
                              region: "us-east-1",
                              force_path_style: true,
                            },
                            {
                              label: "阿里云 OSS",
                              region: "cn-hangzhou",
                              force_path_style: false,
                            },
                            {
                              label: "腾讯云 COS",
                              region: "ap-shanghai",
                              force_path_style: false,
                            },
                            {
                              label: "AWS S3",
                              region: "us-east-1",
                              force_path_style: true,
                            },
                          ] as const
                        ).map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() =>
                              updateS3Field({
                                region: preset.region,
                                force_path_style: preset.force_path_style,
                              })
                            }
                            className="rounded border border-slate-800 bg-slate-950/70 px-2 py-0.5 text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          type="url"
                          value={s3Config.endpoint_url}
                          onChange={(e) =>
                            updateS3Field({ endpoint_url: e.target.value })
                          }
                          placeholder="S3 API 端点（如 https://<id>.r2.cloudflarestorage.com）"
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:col-span-2"
                        />
                        <input
                          type="text"
                          value={s3Config.bucket}
                          onChange={(e) =>
                            updateS3Field({ bucket: e.target.value })
                          }
                          placeholder="Bucket 存储桶名称（如 docrun-vault）"
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={s3Config.region}
                            onChange={(e) =>
                              updateS3Field({ region: e.target.value })
                            }
                            placeholder="Region（R2 填 auto）"
                            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                          />
                          <input
                            type="text"
                            value={settings.s3SyncPrefix}
                            onChange={(e) =>
                              updateSettings({ s3SyncPrefix: e.target.value })
                            }
                            placeholder="同步前缀 DocRunVault"
                            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                          />
                        </div>
                        <input
                          type="text"
                          value={s3Config.access_key_id}
                          onChange={(e) =>
                            updateS3Field({ access_key_id: e.target.value })
                          }
                          placeholder="Access Key ID"
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                        <input
                          type="password"
                          value={s3Config.secret_access_key}
                          onChange={(e) =>
                            updateS3Field({ secret_access_key: e.target.value })
                          }
                          placeholder="Secret Access Key"
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                        <label className="inline-flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={s3Config.force_path_style}
                            onChange={(e) =>
                              updateS3Field({
                                force_path_style: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 accent-sky-500"
                          />
                          <span>Path-Style 路径模式（R2 / MinIO 勾选；OSS / COS 取消）</span>
                        </label>
                        <label className="inline-flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={s3Config.sync_ebook_files}
                            onChange={(e) =>
                              updateS3Field({
                                sync_ebook_files: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 accent-sky-500"
                          />
                          <span>同步电子书原文件</span>
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={s3Busy || !isS3Configured}
                          onClick={() => void handleS3Sync()}
                          className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-40"
                        >
                          {s3Busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          <span>{isEn ? "Sync Now" : "立即双向同步"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={s3Busy || !isS3Configured}
                          onClick={() => void handleS3Test()}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                        >
                          {isEn ? "Test Connection" : "测试连接"}
                        </button>
                      </div>

                      {s3Log && (
                        <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                          {s3Log}
                        </pre>
                      )}
                    </div>
                  )}

                  {/* Provider Panel: GIT REPOSITORY */}
                  {settings.syncProvider === "git" && (
                    <div className="space-y-3 rounded-lg border border-slate-800/90 bg-slate-950/40 p-3.5">
                      <div className="flex items-center justify-between">
                        <div className="font-medium text-slate-100">
                          {isEn ? "Git Repository Sync" : "Git 仓库同步（GitHub / Gitee）"}
                        </div>
                        <button
                          type="button"
                          onClick={() => void refreshSyncInfo()}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>{isEn ? "Refresh" : "刷新状态"}</span>
                        </button>
                      </div>

                      {!gitStatus?.git_available ? (
                        <p className="text-[11px] text-slate-400">
                          {isEn
                            ? "Git CLI not detected on PATH."
                            : "当前环境未检测到 git 命令（仅桌面端支持本地 Git 同步）。"}
                        </p>
                      ) : !gitStatus.is_repo ? (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <p className="text-[11px] text-slate-400">
                            {isEn
                              ? "Current Vault is not a Git repository yet."
                              : "当前笔记目录还不是 Git 仓库，可一键初始化并自动配置 .gitignore。"}
                          </p>
                          <button
                            type="button"
                            disabled={gitBusy}
                            onClick={() => void handleGitInit()}
                            className="shrink-0 rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white shadow-sm hover:bg-sky-500"
                          >
                            {isEn ? "Init Git Repo" : "初始化 Git 仓库"}
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                            <span>
                              分支：
                              <strong className="font-mono text-slate-200">
                                {gitStatus.branch ?? "HEAD"}
                              </strong>
                            </span>
                            <span>
                              未提交变更：
                              <strong className="font-mono text-amber-300">
                                {gitStatus.changed_files.length}
                              </strong>
                            </span>
                            {gitStatus.remote_url ? (
                              <span className="truncate font-mono text-slate-500">
                                origin: {gitStatus.remote_url}
                              </span>
                            ) : (
                              <span className="text-slate-500">
                                未配置 origin 远程仓库（可先本地 Commit）
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={gitRemoteDraft}
                              onChange={(e) => setGitRemoteDraft(e.target.value)}
                              placeholder={
                                gitStatus.remote_url ||
                                "配置远程仓库 origin（https://... 或 git@...）"
                              }
                              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:min-w-[200px]"
                            />
                            <button
                              type="button"
                              disabled={gitBusy || !gitRemoteDraft.trim()}
                              onClick={() => void handleGitSetRemote()}
                              className="shrink-0 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                            >
                              保存远程
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={gitCommitMsg}
                              onChange={(e) => setGitCommitMsg(e.target.value)}
                              placeholder="Commit 提交说明..."
                              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:min-w-[180px]"
                            />
                            <button
                              type="button"
                              disabled={gitBusy}
                              onClick={() => void handleGitSync(false, false)}
                              className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                            >
                              仅 Commit
                            </button>
                            {gitStatus.remote_url && (
                              <button
                                type="button"
                                disabled={gitBusy}
                                onClick={() => void handleGitSync(true, true)}
                                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white shadow-sm hover:bg-sky-500 disabled:opacity-50"
                              >
                                {gitBusy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <UploadCloud className="h-3.5 w-3.5" />
                                )}
                                <span>一键 Pull & Push</span>
                              </button>
                            )}
                          </div>

                          {gitLog && (
                            <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                              {gitLog}
                            </pre>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/70 bg-slate-950/35 px-3 py-2 text-[11px] text-slate-400">
                    <span>
                      {isEn
                        ? "Sync allows only 1 provider to prevent cross-cloud loops. Want redundant backups to multiple storages?"
                        : "同步仅支持单选一个存储（避免多云互相拉扯）；如需把笔记同时冗余备份到多个存储，请前往「多端备份」。"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setTab("backup")}
                      className="shrink-0 font-medium text-sky-400 hover:underline"
                    >
                      {isEn ? "Open Multi-Backup →" : "前往多端备份 →"}
                    </button>
                  </div>
                </section>

                {/* Orphan Images & Unused Assets Cleanup (Sync-Aware) */}
                <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-semibold text-slate-100">
                        <ImageOff className="h-4 w-4 text-amber-400" />
                        <span>
                          {isEn
                            ? "Orphan Images & Unused Assets"
                            : "孤儿图片与未引用附件清理"}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10px] text-slate-400">
                        {isEn
                          ? "Scans assets/, clippings/assets/, and standalone vault images not referenced by any active note. Cleaning + syncing also deletes them from the cloud."
                          : "扫描 assets/、clippings/assets/ 及所有子目录中未被任何笔记引用的图片与附件；清理后可一键同步删除云端对应残留。"}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={orphanBusy}
                      onClick={() => void handleScanOrphans()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      {orphanBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                      <span>{isEn ? "Scan Orphan Images" : "扫描孤儿图片"}</span>
                    </button>
                  </div>

                  {orphanAssets !== null && (
                    <div className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-[11px]">
                      {orphanAssets.length === 0 ? (
                        <div className="text-emerald-300">
                          ✓ 笔记库非常干净，未发现任何孤儿图片或未引用附件。
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-amber-300">
                              发现 {orphanAssets.length} 个未引用文件（已选{" "}
                              {orphanSelected.size} 个，共{" "}
                              {formatBytes(
                                orphanAssets
                                  .filter((a) => orphanSelected.has(a.rel_path))
                                  .reduce((acc, a) => acc + a.byte_size, 0)
                              )}
                              ）
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setOrphanSelected(
                                    new Set(
                                      orphanAssets
                                        .filter((a) => !a.in_trash_only)
                                        .map((a) => a.rel_path)
                                    )
                                  )
                                }
                                className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                              >
                                仅选彻底孤立
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setOrphanSelected(
                                    orphanSelected.size === orphanAssets.length
                                      ? new Set()
                                      : new Set(orphanAssets.map((a) => a.rel_path))
                                  )
                                }
                                className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                              >
                                {orphanSelected.size === orphanAssets.length
                                  ? "取消全选"
                                  : "全选"}
                              </button>
                            </div>
                          </div>

                          <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                            {orphanAssets.map((a) => {
                              const checked = orphanSelected.has(a.rel_path);
                              const thumb = orphanThumbs[a.rel_path];
                              return (
                                <label
                                  key={a.rel_path}
                                  className={`flex cursor-pointer items-center gap-2.5 rounded-md border px-2 py-1.5 transition ${
                                    checked
                                      ? "border-amber-500/35 bg-amber-500/5"
                                      : "border-slate-800/80 bg-slate-900/40 opacity-75"
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      setOrphanConfirmMode(null);
                                      setOrphanSelected((prev) => {
                                        const next = new Set(prev);
                                        if (e.target.checked) next.add(a.rel_path);
                                        else next.delete(a.rel_path);
                                        return next;
                                      });
                                    }}
                                    className="h-3.5 w-3.5 shrink-0 accent-amber-500"
                                  />
                                  {thumb ? (
                                    <img
                                      src={thumb}
                                      alt=""
                                      className="h-9 w-9 shrink-0 rounded border border-slate-700/70 bg-slate-900 object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-slate-800 bg-slate-900 text-slate-500">
                                      <ImageOff className="h-3.5 w-3.5" />
                                    </div>
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate font-mono text-[11px] text-slate-200">
                                      {a.rel_path}
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-500">
                                      <span>{formatBytes(a.byte_size)}</span>
                                      {a.in_trash_only && (
                                        <span className="rounded bg-amber-500/15 px-1.5 py-0.2 text-[9px] text-amber-300">
                                          仅回收站笔记引用
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>

                          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-800/80 pt-2">
                            {orphanConfirmMode ? (
                              <>
                                <span className="mr-auto text-[11px] text-rose-300">
                                  {orphanConfirmMode === "sync"
                                    ? `确认永久删除这 ${orphanSelected.size} 个本地文件并同步删除云端？`
                                    : `确认永久删除这 ${orphanSelected.size} 个本地文件？`}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setOrphanConfirmMode(null)}
                                  className="rounded-md border border-slate-700 px-2.5 py-1 text-slate-300 hover:bg-slate-800"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  disabled={orphanBusy}
                                  onClick={() =>
                                    void handleCleanOrphans(
                                      orphanConfirmMode === "sync"
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-3 py-1 font-medium text-white hover:bg-rose-500 disabled:opacity-40"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>确认永久删除</span>
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={orphanBusy || orphanSelected.size === 0}
                                  onClick={() => setOrphanConfirmMode("local")}
                                  className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 px-2.5 py-1 text-rose-300 ring-1 ring-rose-500/35 hover:bg-rose-500/25 disabled:opacity-40"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>仅清理本地 ({orphanSelected.size})</span>
                                </button>
                                {settings.syncProvider !== "none" &&
                                  onTriggerCloudSync && (
                                    <button
                                      type="button"
                                      disabled={orphanBusy || orphanSelected.size === 0}
                                      onClick={() => setOrphanConfirmMode("sync")}
                                      className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                                    >
                                      <RefreshCw className="h-3 w-3" />
                                      <span>
                                        清理并同步云端 ({orphanSelected.size})
                                      </span>
                                    </button>
                                  )}
                              </>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* TAB 5: MULTI-DESTINATION BACKUP (Supports Multiple Storages Simultaneously) */}
            {tab === "backup" && (
              <div className="space-y-5">
                {/* 1. Multi-Target Backup Selector & One-Click Run */}
                <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-slate-100">
                      <Archive className="h-4 w-4 text-sky-400" />
                      <span>
                        {isEn
                          ? "Multi-Storage Backup (Select Multiple)"
                          : "多端备份目标（可多选，单向备份绝不覆盖本地）"}
                      </span>
                    </div>
                    <span className="rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[10px] font-medium text-sky-300">
                      {isEn
                        ? `${settings.backupTargets.length} selected`
                        : `已勾选 ${settings.backupTargets.length} 个存储`}
                    </span>
                  </div>

                  {/* Multi-Choice Target Cards */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                    {(
                      [
                        {
                          id: "local" as BackupTargetId,
                          label: isEn ? "Local Snapshots" : "本地快照",
                          sub: ".docrun/backups",
                          ready: true,
                          icon: <HardDrive className="h-3.5 w-3.5" />,
                        },
                        {
                          id: "baidu" as BackupTargetId,
                          label: isEn ? "Baidu Netdisk" : "百度网盘",
                          sub: isBaiduLoggedIn
                            ? settings.baiduBackupRoot || "/apps/docrun/Backups"
                            : "未登录授权",
                          ready: isBaiduLoggedIn,
                          icon: <Cloud className="h-3.5 w-3.5" />,
                        },
                        {
                          id: "webdav" as BackupTargetId,
                          label: "WebDAV",
                          sub: webdavConfig.endpoint_url.trim()
                            ? settings.webdavBackupRoot || "DocRunBackups"
                            : "未配置服务器",
                          ready: Boolean(webdavConfig.endpoint_url.trim()),
                          icon: <UploadCloud className="h-3.5 w-3.5" />,
                        },
                        {
                          id: "s3" as BackupTargetId,
                          label: isEn ? "S3 / R2" : "S3 / R2",
                          sub: isS3Configured
                            ? `s3://${s3Config.bucket.trim()}`
                            : "R2 / OSS / MinIO",
                          ready: isS3Configured,
                          icon: <Database className="h-3.5 w-3.5" />,
                        },
                        {
                          id: "git" as BackupTargetId,
                          label: isEn ? "Git Repo" : "Git 仓库",
                          sub: gitStatus?.remote_url
                            ? "Commit & Push"
                            : gitStatus?.is_repo
                              ? "仅本地 Commit"
                              : "未初始化仓库",
                          ready: Boolean(gitStatus?.is_repo),
                          icon: <GitBranch className="h-3.5 w-3.5" />,
                        },
                      ] as const
                    ).map((opt) => {
                      const checked = settings.backupTargets.includes(opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => toggleBackupTarget(opt.id)}
                          className={`flex flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition ${
                            checked
                              ? "border-sky-500/70 bg-sky-500/15 text-sky-200 ring-1 ring-sky-500/30"
                              : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:bg-slate-900/70"
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-1">
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                              {opt.icon}
                              <span>{opt.label}</span>
                            </span>
                            <span
                              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                                checked
                                  ? "border-sky-400 bg-sky-500 text-white"
                                  : "border-slate-600 bg-slate-900 text-transparent"
                              }`}
                            >
                              <Check className="h-2.5 w-2.5" />
                            </span>
                          </div>
                          <span className="flex w-full items-center gap-1 truncate text-[10px] text-slate-400">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                opt.ready ? "bg-emerald-400" : "bg-amber-400/70"
                              }`}
                            />
                            <span className="truncate">{opt.sub}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Master Multi-Backup Action Bar */}
                  <div className="space-y-2.5 rounded-lg border border-slate-800/90 bg-slate-950/45 p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <input
                        type="text"
                        value={backupLabel}
                        onChange={(e) => setBackupLabel(e.target.value)}
                        placeholder={
                          isEn
                            ? "Optional backup note (e.g. before-refactor)..."
                            : "可选备份备注（如：重构前全量备份）..."
                        }
                        className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={
                          multiBackupBusy || settings.backupTargets.length === 0
                        }
                        onClick={() => void handleMultiBackupRun()}
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 font-medium text-white shadow-sm transition hover:bg-sky-500 disabled:opacity-40"
                      >
                        {multiBackupBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {isEn
                            ? `Backup to All Selected (${settings.backupTargets.length})`
                            : `一键备份到已选存储（${settings.backupTargets.length} 个）`}
                        </span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span>
                        {isEn
                          ? "Create timestamped subfolder per cloud backup (off = fast incremental mirror)"
                          : "云端每次按时间戳建独立快照子目录（关闭 = 快速增量备份，省流量省空间）"}
                      </span>
                      <ToggleSwitch
                        checked={settings.cloudBackupTimestamped}
                        onChange={(v) =>
                          updateSettings({ cloudBackupTimestamped: v })
                        }
                      />
                    </div>

                    {multiBackupLog && (
                      <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                        {multiBackupLog}
                      </pre>
                    )}
                  </div>
                </section>

                {/* 2. Local Safety Backups (visible when checked) */}
                {settings.backupTargets.includes("local") && (
                  <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold text-slate-100">
                        <HardDrive className="h-4 w-4 text-sky-400" />
                        <span>
                          {isEn
                            ? "Local Vault Snapshots (.docrun/backups)"
                            : "本地安全快照备份（.docrun/backups）"}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-400">
                        <span>{isEn ? "Keep max" : "最多保留"}</span>
                        <input
                          type="number"
                          min={1}
                          max={50}
                          value={settings.maxBackups}
                          onChange={(e) =>
                            updateSettings({
                              maxBackups: Math.max(
                                1,
                                Number(e.target.value) || 10
                              ),
                            })
                          }
                          className="w-14 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-xs text-slate-100"
                        />
                        <button
                          type="button"
                          disabled={backupBusy || multiBackupBusy}
                          onClick={() => void handleCreateBackup()}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                        >
                          {backupBusy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Archive className="h-3 w-3" />
                          )}
                          <span>{isEn ? "Local Only" : "仅创建本地快照"}</span>
                        </button>
                      </div>
                    </div>

                    <div className="mb-3 flex items-center justify-between text-[11px] text-slate-400">
                      <span>
                        {isEn
                          ? "Auto-create daily safety backup when opening Vault"
                          : "打开 Vault 时自动创建每日安全备份"}
                      </span>
                      <ToggleSwitch
                        checked={settings.autoBackupOnOpen}
                        onChange={(v) => updateSettings({ autoBackupOnOpen: v })}
                      />
                    </div>

                    {backups.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-slate-800 py-4 text-center text-[11px] text-slate-500">
                        {isEn
                          ? "No snapshots yet. Click 'Backup' above to protect your notes."
                          : "暂无本地快照，点击上方「一键备份」或「仅创建本地快照」保护当前笔记库。"}
                      </p>
                    ) : (
                      <div className="max-h-40 space-y-1.5 overflow-y-auto">
                        {backups.map((b) => (
                          <div
                            key={b.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-medium text-slate-200">
                                {b.label}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {formatUnix(b.created_at_unix)} · {b.file_count}{" "}
                                文件 · {formatBytes(b.total_bytes)}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                disabled={backupBusy}
                                onClick={() => void handleRestoreBackup(b)}
                                className="rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/25"
                              >
                                {isEn ? "Restore" : "还原"}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteBackup(b.id)}
                                className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                                title="删除快照"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}

                {/* 3. Baidu Netdisk One-Way Backup Config (visible when checked) */}
                {settings.backupTargets.includes("baidu") && (
                  <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold text-slate-100">
                        <Cloud className="h-4 w-4 text-sky-400" />
                        <span>
                          {isEn
                            ? "Baidu Netdisk Cloud Backup (One-Way)"
                            : "百度网盘云备份（单向推送至独立备份目录）"}
                        </span>
                        {isBaiduLoggedIn && (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                            {baiduUser
                              ? baiduUser.netdisk_name || baiduUser.baidu_name
                              : "已授权"}
                          </span>
                        )}
                      </div>
                      {isBaiduLoggedIn && (
                        <button
                          type="button"
                          disabled={multiBackupBusy || baiduBusy}
                          onClick={() => void handleMultiBackupRun("baidu")}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                        >
                          {isEn ? "Backup to Baidu Only" : "仅备份到百度网盘"}
                        </button>
                      )}
                    </div>

                    {!isBaiduLoggedIn ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/25 bg-sky-500/5 px-3 py-2.5">
                        <span className="text-[11px] text-slate-300">
                          尚未登录百度网盘（与「云同步」共用同一账号授权，一次登录即可同时用于备份）。
                        </span>
                        <button
                          type="button"
                          disabled={baiduBusy}
                          onClick={() => void handleBaiduRelayLogin()}
                          className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-sky-500 disabled:opacity-40"
                        >
                          {baiduBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <LogIn className="h-3.5 w-3.5" />
                          )}
                          <span>一键登录百度网盘</span>
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span className="shrink-0 text-[11px] text-slate-400">
                              备份目录
                            </span>
                            <input
                              type="text"
                              value={settings.baiduBackupRoot}
                              onChange={(e) =>
                                updateSettings({
                                  baiduBackupRoot: e.target.value,
                                })
                              }
                              placeholder="/apps/docrun/Backups"
                              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                            />
                          </div>
                          <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                            <input
                              type="checkbox"
                              checked={baiduConfig.sync_ebook_files}
                              onChange={(e) =>
                                updateBaiduField({
                                  sync_ebook_files: e.target.checked,
                                })
                              }
                              className="h-3.5 w-3.5 accent-sky-500"
                            />
                            <span>包含电子书原文件</span>
                          </label>
                        </div>
                        <p className="text-[10px] text-slate-500">
                          默认使用独立目录{" "}
                          <code className="font-mono">/apps/docrun/Backups</code>
                          ，与同步目录 <code className="font-mono">{baiduConfig.remote_root}</code>{" "}
                          完全隔离，单向上传不会反向改写本地文件。
                        </p>
                      </div>
                    )}
                  </section>
                )}

                {/* 4. WebDAV One-Way Backup Config (visible when checked) */}
                {settings.backupTargets.includes("webdav") && (
                  <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold text-slate-100">
                        <UploadCloud className="h-4 w-4 text-sky-400" />
                        <span>
                          {isEn
                            ? "WebDAV Cloud Backup (Jianguoyun / Nextcloud / Alist)"
                            : "WebDAV 云备份（坚果云 / Nextcloud / Alist，单向推送）"}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={
                            webdavBusy || !webdavConfig.endpoint_url.trim()
                          }
                          onClick={() => void handleWebdavTest()}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                        >
                          测试连接
                        </button>
                        <button
                          type="button"
                          disabled={
                            multiBackupBusy ||
                            webdavBusy ||
                            !webdavConfig.endpoint_url.trim()
                          }
                          onClick={() => void handleMultiBackupRun("webdav")}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                        >
                          仅备份到 WebDAV
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="url"
                        value={webdavConfig.endpoint_url}
                        onChange={(e) =>
                          updateWebdavField({ endpoint_url: e.target.value })
                        }
                        placeholder="https://dav.jianguoyun.com/dav/"
                        className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={settings.webdavBackupRoot}
                        onChange={(e) =>
                          updateSettings({ webdavBackupRoot: e.target.value })
                        }
                        placeholder="独立备份子目录（如 DocRunBackups）"
                        className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={webdavConfig.username}
                        onChange={(e) =>
                          updateWebdavField({ username: e.target.value })
                        }
                        placeholder={isEn ? "Username / Email" : "用户名 / 邮箱"}
                        className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                      <input
                        type="password"
                        value={webdavConfig.password}
                        onChange={(e) =>
                          updateWebdavField({ password: e.target.value })
                        }
                        placeholder={isEn ? "App Password" : "应用专用密码"}
                        className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                    </div>
                    <p className="text-[10px] text-slate-500">
                      即使你的「云同步」选择的是百度网盘或未启用，也可以独立把笔记单向备份到坚果云 / Alist 的{" "}
                      <code className="font-mono">{settings.webdavBackupRoot}</code> 目录。
                    </p>
                  </section>
                )}

                {/* 5. S3-Compatible Object Storage Backup Config (visible when checked) */}
                {settings.backupTargets.includes("s3") && (
                  <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold text-slate-100">
                        <Database className="h-4 w-4 text-sky-400" />
                        <span>
                          {isEn
                            ? "S3-Compatible Backup (Cloudflare R2 / AWS S3 / OSS / MinIO)"
                            : "S3 兼容对象存储备份（Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / MinIO）"}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={s3Busy || !isS3Configured}
                          onClick={() => void handleS3Test()}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                        >
                          {s3Busy ? "测试中..." : "测试连接"}
                        </button>
                        <button
                          type="button"
                          disabled={multiBackupBusy || s3Busy || !isS3Configured}
                          onClick={() => void handleMultiBackupRun("s3")}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                        >
                          仅备份到 S3
                        </button>
                      </div>
                    </div>

                    {/* Quick Provider Presets */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span className="text-slate-500">快速预设：</span>
                      {(
                        [
                          {
                            label: "Cloudflare R2",
                            region: "auto",
                            force_path_style: true,
                          },
                          {
                            label: "MinIO / 自建",
                            region: "us-east-1",
                            force_path_style: true,
                          },
                          {
                            label: "阿里云 OSS",
                            region: "cn-hangzhou",
                            force_path_style: false,
                          },
                          {
                            label: "腾讯云 COS",
                            region: "ap-shanghai",
                            force_path_style: false,
                          },
                          {
                            label: "AWS S3",
                            region: "us-east-1",
                            force_path_style: true,
                          },
                        ] as const
                      ).map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() =>
                            updateS3Field({
                              region: preset.region,
                              force_path_style: preset.force_path_style,
                            })
                          }
                          className="rounded border border-slate-800 bg-slate-950/70 px-2 py-0.5 text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="url"
                        value={s3Config.endpoint_url}
                        onChange={(e) =>
                          updateS3Field({ endpoint_url: e.target.value })
                        }
                        placeholder="S3 API 端点（如 https://<id>.r2.cloudflarestorage.com）"
                        className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:col-span-2"
                      />
                      <input
                        type="text"
                        value={s3Config.bucket}
                        onChange={(e) =>
                          updateS3Field({ bucket: e.target.value })
                        }
                        placeholder="Bucket 存储桶名称（如 docrun-backups）"
                        className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={s3Config.region}
                          onChange={(e) =>
                            updateS3Field({ region: e.target.value })
                          }
                          placeholder="Region（R2 填 auto）"
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                        <input
                          type="text"
                          value={s3Config.prefix}
                          onChange={(e) =>
                            updateS3Field({ prefix: e.target.value })
                          }
                          placeholder="目录前缀 DocRunBackups"
                          className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                        />
                      </div>
                      <input
                        type="text"
                        value={s3Config.access_key_id}
                        onChange={(e) =>
                          updateS3Field({ access_key_id: e.target.value })
                        }
                        placeholder="Access Key ID"
                        className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                      <input
                        type="password"
                        value={s3Config.secret_access_key}
                        onChange={(e) =>
                          updateS3Field({ secret_access_key: e.target.value })
                        }
                        placeholder="Secret Access Key"
                        className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={s3Config.force_path_style}
                          onChange={(e) =>
                            updateS3Field({
                              force_path_style: e.target.checked,
                            })
                          }
                          className="h-3.5 w-3.5 accent-sky-500"
                        />
                        <span>Path-Style 路径模式（R2 / MinIO 勾选；OSS / COS 取消）</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={s3Config.sync_ebook_files}
                          onChange={(e) =>
                            updateS3Field({
                              sync_ebook_files: e.target.checked,
                            })
                          }
                          className="h-3.5 w-3.5 accent-sky-500"
                        />
                        <span>包含电子书原文件</span>
                      </label>
                    </div>

                    {s3Log && (
                      <pre className="max-h-24 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                        {s3Log}
                      </pre>
                    )}
                  </section>
                )}

                {/* 6. Git One-Way Backup Config (visible when checked) */}
                {settings.backupTargets.includes("git") && (
                  <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-semibold text-slate-100">
                        <GitBranch className="h-4 w-4 text-sky-400" />
                        <span>
                          {isEn
                            ? "Git Repository Backup (Commit & Push Only)"
                            : "Git 仓库备份（仅 Commit & Push，不反向 Pull）"}
                        </span>
                      </div>
                      {gitStatus?.is_repo && (
                        <button
                          type="button"
                          disabled={multiBackupBusy || gitBusy}
                          onClick={() => void handleMultiBackupRun("git")}
                          className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                        >
                          仅备份到 Git
                        </button>
                      )}
                    </div>

                    {!gitStatus?.git_available ? (
                      <p className="text-[11px] text-slate-400">
                        当前环境未检测到 git 命令（仅桌面端支持 Git 备份）。
                      </p>
                    ) : !gitStatus.is_repo ? (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-[11px] text-slate-400">
                          当前笔记库尚未初始化为 Git 仓库，初始化后即可将历史版本单向推送到 GitHub / Gitee。
                        </p>
                        <button
                          type="button"
                          disabled={gitBusy}
                          onClick={() => void handleGitInit()}
                          className="shrink-0 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                        >
                          初始化 Git 仓库
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                          <span>
                            分支：
                            <strong className="font-mono text-slate-200">
                              {gitStatus.branch ?? "HEAD"}
                            </strong>
                          </span>
                          <span>
                            未提交变更：
                            <strong className="font-mono text-amber-300">
                              {gitStatus.changed_files.length}
                            </strong>
                          </span>
                          {gitStatus.remote_url ? (
                            <span className="truncate font-mono text-slate-500">
                              origin: {gitStatus.remote_url}
                            </span>
                          ) : (
                            <span className="text-slate-500">
                              未配置 origin（当前仅本地 Commit）
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={gitRemoteDraft}
                            onChange={(e) => setGitRemoteDraft(e.target.value)}
                            placeholder={
                              gitStatus.remote_url ||
                              "配置远程仓库 origin（https://... 或 git@...）"
                            }
                            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:min-w-[200px]"
                          />
                          <button
                            type="button"
                            disabled={gitBusy || !gitRemoteDraft.trim()}
                            onClick={() => void handleGitSetRemote()}
                            className="shrink-0 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                          >
                            保存远程
                          </button>
                        </div>
                      </div>
                    )}
                  </section>
                )}

                {/* 6. Maintenance: Orphan Assets Cleanup & Whole-Vault Batch Export */}
                <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-slate-100">
                      <ImageOff className="h-4 w-4 text-amber-400" />
                      <span>
                        {isEn
                          ? "Vault Maintenance & Batch Export"
                          : "笔记库维护与整库导出"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={orphanBusy}
                        onClick={() => void handleScanOrphans()}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                      >
                        {orphanBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Search className="h-3.5 w-3.5" />
                        )}
                        <span>{isEn ? "Scan assets/" : "扫描孤立附件"}</span>
                      </button>
                      <button
                        type="button"
                        disabled={bundleExportBusy || !vault}
                        onClick={() => void handleBatchExportHtml()}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1.5 font-medium text-emerald-300 ring-1 ring-emerald-500/35 hover:bg-emerald-500/30 disabled:opacity-40"
                      >
                        {bundleExportBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {isEn ? "Export All Notes (HTML)" : "整库导出离线 HTML"}
                        </span>
                      </button>
                    </div>
                  </div>
                  {orphanAssets !== null && (
                    <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-[11px]">
                      {orphanAssets.length === 0 ? (
                        <div className="text-emerald-300">
                          ✓ 所有 assets/ 及子目录图片均已被笔记引用，无需清理。
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-amber-300">
                              发现 {orphanAssets.length} 个未引用图片/附件（已选{" "}
                              {orphanSelected.size} 个，共{" "}
                              {formatBytes(
                                orphanAssets
                                  .filter((a) => orphanSelected.has(a.rel_path))
                                  .reduce((acc, a) => acc + a.byte_size, 0)
                              )}
                              ）
                            </span>
                            <div className="flex items-center gap-1.5">
                              {orphanConfirmMode === "local" ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setOrphanConfirmMode(null)}
                                    className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:bg-slate-800"
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    disabled={orphanBusy}
                                    onClick={() => void handleCleanOrphans(false)}
                                    className="inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-white hover:bg-rose-500"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    <span>确认删除</span>
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setTab("sync")}
                                    className="rounded border border-slate-700 px-2 py-0.5 text-sky-300 hover:bg-slate-800"
                                  >
                                    预览与云端清理 →
                                  </button>
                                  <button
                                    type="button"
                                    disabled={orphanBusy || orphanSelected.size === 0}
                                    onClick={() => setOrphanConfirmMode("local")}
                                    className="inline-flex items-center gap-1 rounded bg-rose-500/20 px-2 py-1 text-rose-300 ring-1 ring-rose-500/40 hover:bg-rose-500/30 disabled:opacity-40"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    <span>清理选中 ({orphanSelected.size})</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="max-h-28 space-y-1 overflow-y-auto font-mono text-[10px] text-slate-400">
                            {orphanAssets.map((a) => (
                              <div
                                key={a.rel_path}
                                className="flex items-center justify-between gap-2"
                              >
                                <span className="truncate">
                                  {a.rel_path}
                                  {a.in_trash_only ? " [仅回收站引用]" : ""}
                                </span>
                                <span className="shrink-0">
                                  {formatBytes(a.byte_size)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </section>

                {/* LAN Companion Shortcut */}
                <section className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/40 p-4">
                  <div className="flex items-center gap-2.5">
                    <Wifi className="h-4 w-4 text-sky-400" />
                    <div>
                      <div className="font-semibold text-slate-100">
                        {isEn ? "LAN Desktop Companion Sync" : "局域网桌面伴侣同步"}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {isEn
                          ? "Open phone/tablet companion access & Syncthing guide."
                          : "开启局域网伴侣服务，手机/平板免安装直接读写笔记并调用本机沙箱。"}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenCompanion();
                    }}
                    className="rounded-md bg-sky-500/20 px-3 py-1.5 font-medium text-sky-300 hover:bg-sky-500/30"
                  >
                    {isEn ? "Configure" : "打开伴侣配置"}
                  </button>
                </section>
              </div>
            )}

            {/* TAB 5: KEYBINDINGS */}
            {tab === "keymaps" && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] text-slate-400">
                    {isEn
                      ? "Click a shortcut pill and press any Ctrl/Shift/Alt key combination to rebind."
                      : "点击右侧按键徽章后直接按下新组合键即可录制（按 Esc 取消）。"}
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      updateSettings({ keybindings: { ...DEFAULT_KEYBINDINGS } })
                    }
                    className="text-[11px] text-sky-400 hover:underline"
                  >
                    {isEn ? "Reset Keybindings" : "恢复默认快捷键"}
                  </button>
                </div>

                <div className="space-y-1.5">
                  {(Object.keys(SHORTCUT_LABELS) as ShortcutActionId[]).map(
                    (actionId) => {
                      const isRec = recordingAction === actionId;
                      return (
                        <div
                          key={actionId}
                          className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-900/40 px-3 py-2"
                        >
                          <span className="text-slate-200">
                            {isEn
                              ? SHORTCUT_LABELS[actionId].en
                              : SHORTCUT_LABELS[actionId].zh}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setRecordingAction(isRec ? null : actionId)
                            }
                            className={`rounded-md border px-2.5 py-1 font-mono text-[11px] transition ${
                              isRec
                                ? "border-sky-400 bg-sky-500/25 text-sky-200"
                                : "border-slate-700 bg-slate-950 text-sky-300 hover:border-sky-500/50"
                            }`}
                          >
                            {isRec
                              ? isEn
                                ? "Press keys..."
                                : "请按下组合键..."
                              : settings.keybindings[actionId]}
                          </button>
                        </div>
                      );
                    }
                  )}
                </div>
              </div>
            )}

            {/* TAB 6: SANDBOX & READER */}
            {tab === "sandbox" && (
              <div className="space-y-5">
                <SettingRow
                  title={isEn ? "Default Notebook Context Sharing" : "默认开启 Notebook 串联上下文"}
                  desc={
                    isEn
                      ? "Share variables/tables across code blocks of the same language."
                      : "同语言代码块自动继承前置变量与 SQL 建表定义。"
                  }
                >
                  <ToggleSwitch
                    checked={notebookContextMode}
                    onChange={setNotebookContextMode}
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Sandbox Timeout (seconds)" : "沙箱单次运行超时（秒）"}
                  desc={
                    isEn
                      ? "Automatically terminate runaway loops after this duration."
                      : "防止死循环卡死，超时自动终止沙箱进程（3-120 秒）。"
                  }
                >
                  <input
                    type="number"
                    min={3}
                    max={120}
                    value={settings.sandboxTimeoutSecs}
                    onChange={(e) =>
                      updateSettings({
                        sandboxTimeoutSecs: Math.max(
                          3,
                          Math.min(120, Number(e.target.value) || 15)
                        ),
                      })
                    }
                    className="w-20 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Auto-Localize Clipped Images" : "剪藏网页时自动下载图片到本地"}
                  desc={
                    isEn
                      ? "Cache remote images inside Vault so clipped notes work offline."
                      : "自动将外部文章图片缓存进 Vault 相对目录，防图床失效。"
                  }
                >
                  <ToggleSwitch
                    checked={settings.autoLocalizeImages}
                    onChange={(v) => updateSettings({ autoLocalizeImages: v })}
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "Refresh RSS Feeds on Startup" : "打开软件时自动刷新 RSS 订阅"}
                  desc={
                    isEn
                      ? "Silently fetch latest articles once whenever you open a Vault."
                      : "启动 DocRun 或打开笔记库时在后台自动拉取一次最新订阅内容。"
                  }
                >
                  <ToggleSwitch
                    checked={settings.rssAutoRefreshOnOpen}
                    onChange={(v) => updateSettings({ rssAutoRefreshOnOpen: v })}
                  />
                </SettingRow>

                <SettingRow
                  title={isEn ? "RSS Scheduled Auto-Refresh" : "RSS 订阅定时自动刷新计划"}
                  desc={
                    isEn
                      ? "Automatically refresh subscribed feeds on a schedule and when resuming."
                      : "按计划定时在后台拉取所有 RSS 更新，从后台切回超时时也会自动补刷。"
                  }
                >
                  <select
                    value={settings.rssAutoRefreshMins}
                    onChange={(e) =>
                      updateSettings({
                        rssAutoRefreshMins: Number(e.target.value) || 0,
                      })
                    }
                    className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                  >
                    <option value={0}>{isEn ? "Manual only" : "关闭定时（仅手动）"}</option>
                    <option value={15}>{isEn ? "Every 15 min" : "每 15 分钟"}</option>
                    <option value={30}>{isEn ? "Every 30 min" : "每 30 分钟"}</option>
                    <option value={60}>{isEn ? "Every 1 hour" : "每 1 小时"}</option>
                    <option value={180}>{isEn ? "Every 3 hours" : "每 3 小时"}</option>
                  </select>
                </SettingRow>

                <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3.5">
                  <div className="mb-2 font-semibold text-slate-200">
                    {isEn ? "Detected Local Toolchains" : "已探测本机语言工具链"}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {runners.map((r) => (
                      <span
                        key={r.id}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-300"
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            r.installed ? "bg-emerald-400" : "bg-amber-400"
                          }`}
                        />
                        <span>{r.display_name}</span>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Custom Runner TOML Manager (.docrun/runners/*.toml) */}
                <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-200">
                        {isEn
                          ? "Custom Language Runners (.docrun/runners/*.toml)"
                          : "自定义语言 Runner 管理（.docrun/runners/*.toml）"}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {isEn
                          ? "Add any interpreter/compiler via TOML without recompiling DocRun."
                          : "可视化新增或编辑任意语言执行器（Lua、Ruby、PHP、Perl 等），即时生效。"}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {CUSTOM_RUNNER_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => {
                            setRunnerTomlDraft(tpl.toml);
                            setRunnerMsg(null);
                          }}
                          className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-300 hover:border-sky-500/50 hover:text-sky-300"
                        >
                          <Plus className="h-2.5 w-2.5" />
                          <span>{tpl.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {customRunners.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {customRunners.map((cr) => (
                        <div
                          key={cr.id}
                          className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-[11px] text-sky-200"
                        >
                          <button
                            type="button"
                            onClick={() => setRunnerTomlDraft(cr.toml_content)}
                            className="hover:underline"
                          >
                            {cr.display_name} ({cr.id})
                          </button>
                          <button
                            type="button"
                            disabled={runnerBusy}
                            onClick={() => void handleDeleteCustomRunner(cr.id)}
                            className="text-slate-400 hover:text-rose-400"
                            title="删除该自定义 Runner"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <textarea
                    rows={8}
                    value={runnerTomlDraft}
                    onChange={(e) => setRunnerTomlDraft(e.target.value)}
                    spellCheck={false}
                    className="w-full rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] leading-relaxed text-slate-200 focus:border-sky-500 focus:outline-none"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">
                      {runnerMsg ?? "保存后将自动校验 TOML 并刷新本机工具链列表"}
                    </span>
                    <button
                      type="button"
                      disabled={runnerBusy}
                      onClick={() => void handleSaveCustomRunner()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-sky-500/20 px-3 py-1.5 font-medium text-sky-300 ring-1 ring-sky-500/35 hover:bg-sky-500/30 disabled:opacity-40"
                    >
                      {runnerBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      <span>{isEn ? "Validate & Save TOML" : "校验并保存 Runner"}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SettingRow({
  title,
  desc,
  children,
}: {
  title: string;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2.5 border-b border-slate-800/70 pb-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <div className="min-w-0 flex-1">
        <div className="font-medium text-slate-100">{title}</div>
        <div className="mt-0.5 text-[11px] text-slate-400">{desc}</div>
      </div>
      <div className="w-full sm:w-auto sm:shrink-0">{children}</div>
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
        checked ? "bg-sky-500" : "bg-slate-700"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-4.5" : "translate-x-1"
        }`}
      />
    </button>
  );
}

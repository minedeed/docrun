import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  appCheckUpdate,
  appDownloadUpdate,
  appInstallDownloadedUpdate,
  appRelaunch,
  isMobilePlatform,
  onAppUpdateProgress,
  openExternalUrl,
  type AppUpdateDownloadResult,
  type AppUpdateInfo,
  type AppUpdateInstallResult,
  type AppUpdateProgress,
} from "../lib/ipc";
import { isEinkEdition } from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";

const AUTO_CHECK_KEY = "docrun_auto_check_update_v1";

export function getAutoCheckUpdateEnabled(): boolean {
  if (typeof localStorage === "undefined") return true;
  return localStorage.getItem(AUTO_CHECK_KEY) !== "false";
}

export function setAutoCheckUpdateEnabled(enabled: boolean): void {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(AUTO_CHECK_KEY, enabled ? "true" : "false");
  }
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface UpdateCheckCardProps {
  initialInfo?: AppUpdateInfo | null;
  isEn?: boolean;
  onShowToast?: (msg: string) => void;
}

export function UpdateCheckCard({
  initialInfo = null,
  isEn = false,
  onShowToast,
}: UpdateCheckCardProps) {
  const [checking, setChecking] = useState(false);
  const [info, setInfo] = useState<AppUpdateInfo | null>(initialInfo);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installResult, setInstallResult] =
    useState<AppUpdateInstallResult | null>(null);
  const [progress, setProgress] = useState<AppUpdateProgress | null>(null);
  const [downloaded, setDownloaded] = useState<AppUpdateDownloadResult | null>(
    null
  );
  const [autoCheck, setAutoCheck] = useState<boolean>(getAutoCheckUpdateEnabled);
  const githubMirrorUrl = useDocRunStore((s) => s.settings.githubMirrorUrl);
  const langIsEn = useDocRunStore((s) => s.settings.language === "en");
  const effectiveEn = isEn || langIsEn;

  const isInk = isEinkEdition();
  const isMobile = isMobilePlatform();

  useEffect(() => {
    if (initialInfo) setInfo(initialInfo);
  }, [initialInfo]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void onAppUpdateProgress((p) => setProgress(p)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const handleCheck = useCallback(async () => {
    setChecking(true);
    setError(null);
    setDownloaded(null);
    setInstallResult(null);
    try {
      const res = await appCheckUpdate(
        isInk ? "eink" : "standard",
        githubMirrorUrl || undefined
      );
      setInfo(res);
      if (!res.has_update) {
        onShowToast?.(
          effectiveEn
            ? `Already up to date (v${res.current_version})`
            : `当前已是最新版本（v${res.current_version}）`
        );
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setChecking(false);
    }
  }, [effectiveEn, githubMirrorUrl, isInk, onShowToast]);

  const runInstall = useCallback(
    async (savedPath: string) => {
      setInstalling(true);
      setError(null);
      try {
        const res = await appInstallDownloadedUpdate(savedPath);
        setInstallResult(res);
        if (res.message) {
          onShowToast?.(res.message);
        }
      } catch (err) {
        setError(String(err));
      } finally {
        setInstalling(false);
      }
    },
    [onShowToast]
  );

  const handleDownloadAndInstall = useCallback(async () => {
    if (!info?.asset_url || !info.asset_name) {
      if (info?.release_url) {
        void openExternalUrl(info.release_url);
      }
      return;
    }
    setDownloading(true);
    setError(null);
    setInstallResult(null);
    setProgress({ downloaded: 0, total: info.asset_size, percent: 0 });
    try {
      const result = await appDownloadUpdate(
        info.asset_url,
        info.asset_name,
        info.expected_sha256 ?? null,
        githubMirrorUrl || undefined
      );
      setDownloaded(result);
      setDownloading(false);
      if (result.saved_path) {
        onShowToast?.(
          effectiveEn
            ? `Downloaded ${result.file_name}`
            : `更新包下载完成：${result.file_name}`
        );
        // Automatically launch installer (pkexec apt-get on Ubuntu/Debian .deb, AppImage atomic swap, native installer on Android/Windows/macOS)
        await runInstall(result.saved_path);
      }
    } catch (err) {
      setError(String(err));
      setDownloading(false);
    }
  }, [effectiveEn, githubMirrorUrl, info, onShowToast, runInstall]);

  return (
    <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <Sparkles className="h-3.5 w-3.5 text-sky-400" />
            <span>
              {isEn ? "Application Updates" : "应用版本与自动更新"}
            </span>
            {isInk && (
              <span className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] font-normal text-slate-300">
                墨水屏版
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            {info
              ? info.has_update
                ? isEn
                  ? `New version available: v${info.current_version} → v${info.latest_version}`
                  : `发现新版本：v${info.current_version} → v${info.latest_version}`
                : isEn
                  ? `You are on the latest version (v${info.current_version}).`
                  : `当前已是最新版本（v${info.current_version}）。`
              : isEn
                ? "Checks GitHub Releases and downloads the matching installer automatically."
                : "自动检测 GitHub Releases 新版本，按当前系统与版本匹配安装包并自动下载。"}
          </p>
        </div>

        <button
          type="button"
          disabled={checking || downloading}
          onClick={() => void handleCheck()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`} />
          <span>
            {checking
              ? isEn
                ? "Checking..."
                : "检查中..."
              : isEn
                ? "Check for Updates"
                : "检查更新"}
          </span>
        </button>
      </div>

      {/* Auto-check on startup toggle */}
      <label className="flex cursor-pointer items-center justify-between border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-300">
        <span>
          {isEn ? "Automatically check for updates on startup" : "启动时自动检查更新"}
        </span>
        <input
          type="checkbox"
          checked={autoCheck}
          onChange={(e) => {
            setAutoCheck(e.target.checked);
            setAutoCheckUpdateEnabled(e.target.checked);
          }}
          className="h-3.5 w-3.5 accent-sky-500"
        />
      </label>

      {error && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
          {error}
        </div>
      )}

      {info && info.has_update && (
        <div className="space-y-2.5 rounded-lg border border-sky-500/35 bg-sky-500/10 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-sky-200">
              {info.release_name || `DocRun v${info.latest_version}`}
            </span>
            {info.asset_name && (
              <span className="font-mono text-[10px] text-slate-400">
                {info.asset_name}
                {info.asset_size > 0 ? ` · ${formatBytes(info.asset_size)}` : ""}
              </span>
            )}
          </div>

          {info.release_notes.trim() && (
            <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded border border-slate-800/80 bg-slate-950/60 p-2 font-sans text-[11px] leading-relaxed text-slate-300">
              {info.release_notes.trim()}
            </pre>
          )}

          {downloading && progress && (
            <div className="space-y-1">
              <div className="flex items-center justify-between font-mono text-[10px] text-sky-200">
                <span>
                  {isEn ? "Downloading..." : "正在下载更新包..."} {progress.percent}%
                </span>
                <span>
                  {formatBytes(progress.downloaded)}
                  {progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ""}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full bg-sky-400"
                  style={{ width: `${Math.max(2, progress.percent)}%` }}
                />
              </div>
            </div>
          )}

          {downloaded && downloaded.saved_path && (
            <div className="space-y-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-200">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 truncate font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="truncate">
                    {installResult?.needs_restart
                      ? isEn
                        ? "Update installed! Restart to apply."
                        : "更新已安装完成，请重启生效"
                      : installing
                        ? isEn
                          ? "Installing update (enter system password if prompted)..."
                          : "正在安装更新（请在系统弹窗输入密码）..."
                        : `${isEn ? "Ready:" : "已下载："} ${downloaded.file_name}`}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {installResult?.needs_restart ? (
                    <button
                      type="button"
                      onClick={() => void appRelaunch()}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 font-medium text-white shadow-sm hover:bg-emerald-500"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>{isEn ? "Restart Now" : "立即重启 DocRun"}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={installing}
                      onClick={() => void runInstall(downloaded.saved_path)}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 font-medium text-white shadow-sm hover:bg-emerald-500 disabled:opacity-60"
                    >
                      <FolderOpen className="h-3 w-3" />
                      <span>
                        {installing
                          ? isEn
                            ? "Installing..."
                            : "安装中..."
                          : isMobile
                            ? "立即安装 APK"
                            : downloaded.file_name.toLowerCase().endsWith(".deb")
                              ? "一键安装更新"
                              : "打开安装包"}
                      </span>
                    </button>
                  )}
                  {downloaded.file_name.toLowerCase().endsWith(".deb") &&
                    !installResult?.needs_restart && (
                      <button
                        type="button"
                        onClick={() => {
                          const cmd = `sudo apt install -y "${downloaded.saved_path}"`;
                          void navigator.clipboard.writeText(cmd);
                          onShowToast?.("已复制终端安装命令");
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 font-medium text-emerald-200 hover:bg-emerald-500/25"
                        title="复制终端升级命令"
                      >
                        <Copy className="h-3 w-3" />
                        <span>复制命令</span>
                      </button>
                    )}
                </div>
              </div>
              {installResult?.message && !installResult.needs_restart && (
                <p className="text-[10px] opacity-85">{installResult.message}</p>
              )}
              {downloaded.sha256 && (
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] opacity-85">
                  <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-400" />
                  <span>
                    {downloaded.verified
                      ? effectiveEn
                        ? "SHA-256 Verified"
                        : "SHA-256 校验通过"
                      : "SHA-256"}
                    : {downloaded.sha256.slice(0, 16)}…
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {info.asset_url && info.asset_name ? (
              <button
                type="button"
                disabled={downloading || installing}
                onClick={() => void handleDownloadAndInstall()}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
                  downloaded
                    ? "border border-slate-700 bg-slate-950/70 text-slate-300 hover:border-sky-500/50 hover:text-sky-300"
                    : "bg-sky-600 text-white shadow-sm hover:bg-sky-500"
                }`}
              >
                <Download className="h-3.5 w-3.5" />
                <span>
                  {downloading
                    ? isEn
                      ? "Downloading..."
                      : "下载中..."
                    : downloaded
                      ? isEn
                        ? "Re-download"
                        : "重新下载"
                      : isMobile
                        ? isEn
                          ? "Download & Install APK"
                          : "自动下载并安装 APK"
                        : isEn
                          ? "Download & Install"
                          : "自动下载并安装"}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void openExternalUrl(info.release_url)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-600 hover:text-slate-100"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>{isEn ? "Release Page" : "查看发布页"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface UpdateAvailableModalProps {
  info: AppUpdateInfo | null;
  onClose: () => void;
  onShowToast?: (msg: string) => void;
}

export function UpdateAvailableModal({
  info,
  onClose,
  onShowToast,
}: UpdateAvailableModalProps) {
  if (!info || !info.has_update) return null;
  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="docrun-popover w-full max-w-md rounded-2xl border border-slate-700 p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">
            发现 DocRun 新版本 v{info.latest_version}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <UpdateCheckCard initialInfo={info} onShowToast={onShowToast} />
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
          >
            稍后提醒
          </button>
        </div>
      </div>
    </div>
  );
}

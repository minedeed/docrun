import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import {
  appCheckUpdate,
  appDownloadUpdate,
  appInstallDownloadedUpdate,
  isMobilePlatform,
  onAppUpdateProgress,
  openExternalUrl,
  type AppUpdateDownloadResult,
  type AppUpdateInfo,
  type AppUpdateProgress,
} from "../lib/ipc";
import { isEinkEdition } from "../lib/themes";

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
  const [progress, setProgress] = useState<AppUpdateProgress | null>(null);
  const [downloaded, setDownloaded] = useState<AppUpdateDownloadResult | null>(
    null
  );
  const [autoCheck, setAutoCheck] = useState<boolean>(getAutoCheckUpdateEnabled);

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
    try {
      const res = await appCheckUpdate(isInk ? "eink" : "standard");
      setInfo(res);
      if (!res.has_update) {
        onShowToast?.(
          isEn
            ? `Already up to date (v${res.current_version})`
            : `当前已是最新版本（v${res.current_version}）`
        );
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setChecking(false);
    }
  }, [isEn, isInk, onShowToast]);

  const handleDownloadAndInstall = useCallback(async () => {
    if (!info?.asset_url || !info.asset_name) {
      if (info?.release_url) {
        void openExternalUrl(info.release_url);
      }
      return;
    }
    setDownloading(true);
    setError(null);
    setProgress({ downloaded: 0, total: info.asset_size, percent: 0 });
    try {
      const result = await appDownloadUpdate(info.asset_url, info.asset_name);
      setDownloaded(result);
      if (result.saved_path) {
        onShowToast?.(
          isEn
            ? `Downloaded ${result.file_name}`
            : `更新包下载完成：${result.file_name}`
        );
        // Automatically launch installer on Android or open installer/folder on Desktop
        await appInstallDownloadedUpdate(result.saved_path);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setDownloading(false);
    }
  }, [info, isEn, onShowToast]);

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
            <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {isEn ? "Ready:" : "已下载："} {downloaded.file_name}
                </span>
              </span>
              <button
                type="button"
                onClick={() =>
                  void appInstallDownloadedUpdate(downloaded.saved_path)
                }
                className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-500/25 px-2 py-0.5 font-medium text-emerald-100 hover:bg-emerald-500/35"
              >
                <FolderOpen className="h-3 w-3" />
                <span>{isMobile ? "立即安装 APK" : "打开安装包"}</span>
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {info.asset_url && info.asset_name ? (
              <button
                type="button"
                disabled={downloading}
                onClick={() => void handleDownloadAndInstall()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/25 px-3 py-1.5 text-xs font-medium text-sky-100 ring-1 ring-sky-500/45 hover:bg-sky-500/35 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>
                  {downloading
                    ? isEn
                      ? "Downloading..."
                      : "下载中..."
                    : isMobile
                      ? isEn
                        ? "Download & Install APK"
                        : "自动下载并安装 APK"
                      : isEn
                        ? "Download Update"
                        : "自动下载更新包"}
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

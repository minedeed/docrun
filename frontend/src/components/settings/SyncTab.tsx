import {
  ChevronDown,
  Cloud,
  CloudOff,
  Database,
  ExternalLink,
  GitBranch,
  ImageOff,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  QrCode,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { openExternalUrl } from "../../lib/ipc";
import { saveSecret, SECRET_KEYS } from "../../lib/secureStore";
import type { SyncProviderId } from "../../lib/settings";
import { useDocRunStore } from "../../store/docrunStore";
import {
  formatBytes,
  formatUnix,
  type SettingsTab,
} from "./SettingsPrimitives";
import type { SyncBackupState } from "./useSyncBackupState";

interface SyncTabProps {
  isEn: boolean;
  syncState: SyncBackupState;
  setTab: (tab: SettingsTab) => void;
  onTriggerCloudSync?: () => Promise<void>;
}

export default function SyncTab({
  isEn,
  syncState,
  setTab,
  onTriggerCloudSync,
}: SyncTabProps) {
  const { settings, updateSettings } = useDocRunStore();
  const {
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
    handleScanOrphans,
    handleCleanOrphans,
    handleGitInit,
    handleGitSetRemote,
    handleGitSync,
    refreshSyncInfo,
  } = syncState;

  return (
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
  );
}

import {
  Archive,
  Check,
  Cloud,
  Database,
  Download,
  GitBranch,
  HardDrive,
  ImageOff,
  Loader2,
  LogIn,
  Search,
  Trash2,
  UploadCloud,
  Wifi,
} from "lucide-react";
import type { BackupTargetId } from "../../lib/settings";
import { useDocRunStore } from "../../store/docrunStore";
import {
  formatBytes,
  formatUnix,
  ToggleSwitch,
  type SettingsTab,
} from "./SettingsPrimitives";
import type { SyncBackupState } from "./useSyncBackupState";

interface BackupTabProps {
  isEn: boolean;
  syncState: SyncBackupState;
  setTab: (tab: SettingsTab) => void;
  onClose: () => void;
  onOpenCompanion: () => void;
}

export default function BackupTab({
  isEn,
  syncState,
  setTab,
  onClose,
  onOpenCompanion,
}: BackupTabProps) {
  const { settings, updateSettings, vault } = useDocRunStore();
  const {
    backups,
    backupLabel,
    setBackupLabel,
    backupBusy,
    multiBackupBusy,
    multiBackupLog,
    gitStatus,
    gitRemoteDraft,
    setGitRemoteDraft,
    gitBusy,
    webdavConfig,
    webdavBusy,
    s3Config,
    s3Busy,
    s3Log,
    isS3Configured,
    baiduConfig,
    baiduUser,
    baiduBusy,
    isBaiduLoggedIn,
    orphanAssets,
    orphanBusy,
    orphanSelected,
    orphanConfirmMode,
    setOrphanConfirmMode,
    bundleExportBusy,
    updateWebdavField,
    updateS3Field,
    updateBaiduField,
    handleS3Test,
    handleWebdavTest,
    handleBaiduRelayLogin,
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
  } = syncState;

  return (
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
  );
}

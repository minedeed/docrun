import { Cloud, Loader2, ShieldCheck } from "lucide-react";
import { useT } from "../lib/i18n";
import {
  stepUiZoom,
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
} from "../lib/settings";
import { APP_THEMES, THEME_BY_ID } from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";
import { isMobilePlatform, isTauriRuntime } from "../lib/ipc";

interface StatusBarProps {
  docStats: { chars: number; codeBlocks: number; readMins: number };
  backlinksCount: number;
  cloudSyncConfigured?: boolean;
  cloudSyncBusy?: boolean;
  cloudSyncLabel?: string;
  onCloudSync?: () => void;
  onOpenAbout?: () => void;
}

export default function StatusBar({
  docStats,
  backlinksCount,
  cloudSyncConfigured = false,
  cloudSyncBusy = false,
  cloudSyncLabel,
  onCloudSync,
  onOpenAbout,
}: StatusBarProps) {
  const { t, lang } = useT();
  const isEn = lang === "en";
  const { settings, appTheme, setAppTheme, notebookContextMode, status } =
    useDocRunStore();
  const isDesktopApp =
    isTauriRuntime() && !isMobilePlatform(status?.sandbox?.platform);

  return (
    <footer
      className={`docrun-no-print ${
        isDesktopApp ? "flex" : "hidden lg:flex"
      } h-6 shrink-0 items-center justify-between border-t border-slate-800/80 bg-slate-900 px-3 text-[11px] text-slate-400`}
    >
      <div className="flex items-center gap-3">
        <span>
          {docStats.chars} {t("status.chars")}
        </span>
        <span>
          {docStats.codeBlocks} {t("status.codeBlocks")}
        </span>
        <span>
          {docStats.readMins} {t("status.readMins")}
        </span>
        <span>
          {t("status.backlinks")} {backlinksCount}
        </span>
        {settings.dailyWordGoal > 0 && (
          <span
            className="inline-flex items-center gap-1.5"
            title={`${t("status.goal")}: ${docStats.chars} / ${settings.dailyWordGoal}`}
          >
            <span>
              {t("status.goal")}{" "}
              {Math.min(
                100,
                Math.round((docStats.chars / settings.dailyWordGoal) * 100)
              )}
              %
            </span>
            <span className="inline-block h-1.5 w-14 overflow-hidden rounded-full bg-slate-800">
              <span
                className="block h-full bg-sky-400 transition-all"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((docStats.chars / settings.dailyWordGoal) * 100)
                  )}%`,
                }}
              />
            </span>
          </span>
        )}
      </div>
      <div className="flex items-center gap-3">
        <span>
          {t("status.notebook")}：
          {notebookContextMode ? t("status.on") : t("status.off")}
        </span>
        <div className="inline-flex items-center gap-0.5 rounded px-1">
          <button
            type="button"
            disabled={settings.uiZoom <= UI_ZOOM_MIN}
            onClick={() => {
              const next = stepUiZoom(settings.uiZoom, -10);
              useDocRunStore.getState().updateSettings({ uiZoom: next });
            }}
            className="rounded px-1 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-35"
            title="整体缩小 (-10%)"
          >
            −
          </button>
          <button
            type="button"
            onClick={() =>
              useDocRunStore
                .getState()
                .updateSettings({ uiZoom: UI_ZOOM_DEFAULT })
            }
            className={`rounded px-1 font-mono hover:bg-slate-800 hover:text-slate-100 ${
              settings.uiZoom !== UI_ZOOM_DEFAULT ? "text-sky-300" : ""
            }`}
            title="点击还原默认缩放 (100%)"
          >
            {t("status.zoom")} {settings.uiZoom}%
          </button>
          <button
            type="button"
            disabled={settings.uiZoom >= UI_ZOOM_MAX}
            onClick={() => {
              const next = stepUiZoom(settings.uiZoom, 10);
              useDocRunStore.getState().updateSettings({ uiZoom: next });
            }}
            className="rounded px-1 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-35"
            title="整体放大 (+10%)"
          >
            +
          </button>
        </div>
        <button
          type="button"
          onClick={() => {
            const idx = APP_THEMES.findIndex((th) => th.id === appTheme);
            const next = APP_THEMES[(idx + 1) % APP_THEMES.length];
            setAppTheme(next.id);
          }}
          className="inline-flex items-center gap-1 rounded px-1 hover:bg-slate-800 hover:text-slate-200"
          title="点击循环切换全局主题（或在顶部标题栏选择）"
        >
          <span
            className="inline-block h-2 w-2 rounded-full border border-slate-500/60"
            style={{ backgroundColor: THEME_BY_ID[appTheme].swatchAccent }}
          />
          <span>
            {t("status.theme")}：{THEME_BY_ID[appTheme].name}
          </span>
        </button>
        {onCloudSync && (
          <button
            type="button"
            disabled={cloudSyncBusy}
            onClick={onCloudSync}
            className="inline-flex items-center gap-1 rounded px-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-60"
            title={
              cloudSyncConfigured
                ? isEn
                  ? `Sync now (${cloudSyncLabel ?? "Cloud"})`
                  : `立即双向同步（${cloudSyncLabel ?? "云同步"}）`
                : isEn
                  ? "Configure Cloud Sync"
                  : "配置云同步（百度网盘 / WebDAV / S3 / Git）"
            }
          >
            {cloudSyncBusy ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
            ) : (
              <Cloud
                className={`h-3 w-3 shrink-0 ${
                  cloudSyncConfigured ? "text-sky-400" : "text-slate-400"
                }`}
              />
            )}
            <span>
              {cloudSyncBusy
                ? isEn
                  ? "Syncing"
                  : "同步中"
                : isEn
                  ? "Sync"
                  : "云同步"}
            </span>
            {cloudSyncConfigured && !cloudSyncBusy && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            )}
          </button>
        )}
        {status && (
          <button
            type="button"
            onClick={onOpenAbout}
            className="inline-flex items-center gap-1 rounded px-1 font-mono text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            title={
              status.sandbox.note
                ? `代码沙箱：${status.sandbox.backend}（${status.sandbox.note}）— 点击查看详情`
                : `代码沙箱：${status.sandbox.backend} — 点击查看详情`
            }
          >
            <ShieldCheck
              className={`h-3 w-3 shrink-0 ${
                status.sandbox.available ? "text-emerald-400" : "text-amber-400"
              }`}
            />
            <span>{status.sandbox.backend}</span>
          </button>
        )}
      </div>
    </footer>
  );
}

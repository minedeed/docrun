import { useT } from "../lib/i18n";
import {
  stepUiZoom,
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
} from "../lib/settings";
import { APP_THEMES, THEME_BY_ID } from "../lib/themes";
import { useDocRunStore } from "../store/docrunStore";

interface StatusBarProps {
  docStats: { chars: number; codeBlocks: number; readMins: number };
  backlinksCount: number;
}

export default function StatusBar({ docStats, backlinksCount }: StatusBarProps) {
  const { t } = useT();
  const { settings, appTheme, setAppTheme, notebookContextMode, status } =
    useDocRunStore();

  return (
    <footer className="docrun-no-print hidden h-6 shrink-0 items-center justify-between border-t border-slate-800/80 bg-slate-900 px-3 text-[11px] text-slate-400 lg:flex">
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
        {status && (
          <span className="font-mono text-slate-500">
            {status.sandbox.backend}
          </span>
        )}
      </div>
    </footer>
  );
}

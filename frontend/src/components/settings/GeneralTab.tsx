import { useEffect, useState } from "react";
import {
  isMobilePlatform,
  isTauriRuntime,
  remoteLinkGetPrefs,
  remoteLinkHostStart,
  remoteLinkHostStatus,
  remoteLinkSavePrefs,
} from "../../lib/ipc";
import { DEFAULT_GITHUB_MIRROR_URL } from "../../lib/settings";
import { useDocRunStore } from "../../store/docrunStore";
import { UpdateCheckCard } from "../UpdatePanel";
import { SettingRow, ToggleSwitch } from "./SettingsPrimitives";

interface GeneralTabProps {
  isEn: boolean;
  onShowToast: (msg: string) => void;
  onClose?: () => void;
  onOpenCompanion?: () => void;
}

export default function GeneralTab({
  isEn,
  onShowToast,
  onClose,
  onOpenCompanion,
}: GeneralTabProps) {
  const { settings, updateSettings } = useDocRunStore();
  const showDesktopRemoteLink = isTauriRuntime() && !isMobilePlatform();
  const [autoStartRemoteLink, setAutoStartRemoteLink] = useState(true);
  const [autoStartBusy, setAutoStartBusy] = useState(false);

  useEffect(() => {
    if (!showDesktopRemoteLink) return;
    let active = true;
    void remoteLinkGetPrefs()
      .then((prefs) => {
        if (active) setAutoStartRemoteLink(prefs.auto_start_host ?? true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [showDesktopRemoteLink]);

  const handleToggleAutoStartRemoteLink = async (next: boolean) => {
    if (autoStartBusy) return;
    setAutoStartBusy(true);
    const prev = autoStartRemoteLink;
    setAutoStartRemoteLink(next);
    try {
      const cur = await remoteLinkGetPrefs();
      const saved = await remoteLinkSavePrefs({
        ...cur,
        auto_start_host: next,
      });
      setAutoStartRemoteLink(saved.auto_start_host);
      if (next) {
        const hs = await remoteLinkHostStatus().catch(() => null);
        if (!hs?.running) {
          await remoteLinkHostStart(saved.relay_url).catch(() => {});
        }
        onShowToast(
          isEn
            ? "Auto-start 5G Remote Link enabled"
            : "已开启启动时自动运行 5G 远程联机"
        );
      } else {
        onShowToast(
          isEn
            ? "Auto-start 5G Remote Link disabled"
            : "已关闭启动时自动运行 5G 远程联机"
        );
      }
    } catch (err) {
      setAutoStartRemoteLink(prev);
      onShowToast(String(err));
    } finally {
      setAutoStartBusy(false);
    }
  };

  return (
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

                {showDesktopRemoteLink && (
                  <SettingRow
                    title={
                      isEn
                        ? "Auto-start 5G Remote Link"
                        : "启动时自动开启 5G 远程联机"
                    }
                    desc={
                      isEn
                        ? "Keep Desktop Remote Link online automatically on launch so your phone can connect anytime."
                        : "默认开启；每次打开桌面端自动启动远程联机服务，手机 5G 随时一键直连无需手动开启。"
                    }
                  >
                    <div className="flex items-center gap-2.5">
                      {onOpenCompanion && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose?.();
                            onOpenCompanion();
                          }}
                          className="rounded-md border border-slate-700/80 bg-slate-900/70 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-sky-500/50 hover:text-sky-300"
                        >
                          {isEn ? "Manage Link" : "管理联机"}
                        </button>
                      )}
                      <ToggleSwitch
                        checked={autoStartRemoteLink}
                        onChange={(v) => void handleToggleAutoStartRemoteLink(v)}
                      />
                    </div>
                  </SettingRow>
                )}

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
  );
}

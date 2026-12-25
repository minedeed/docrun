import { useEffect } from "react";
import {
  DEFAULT_KEYBINDINGS,
  formatShortcutFromEvent,
  type ShortcutActionId,
} from "../../lib/settings";
import { useDocRunStore } from "../../store/docrunStore";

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

interface KeymapsTabProps {
  open: boolean;
  isEn: boolean;
  recordingAction: ShortcutActionId | null;
  setRecordingAction: (action: ShortcutActionId | null) => void;
  onShowToast: (msg: string) => void;
}

export default function KeymapsTab({
  open,
  isEn,
  recordingAction,
  setRecordingAction,
  onShowToast,
}: KeymapsTabProps) {
  const { settings, updateSettings } = useDocRunStore();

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
  }, [
    open,
    recordingAction,
    setRecordingAction,
    settings.keybindings,
    updateSettings,
    onShowToast,
    isEn,
  ]);

  return (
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
  );
}

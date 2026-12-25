import { useDocRunStore } from "../../store/docrunStore";
import { SettingRow, ToggleSwitch } from "./SettingsPrimitives";

interface EditorTabProps {
  isEn: boolean;
}

export default function EditorTab({ isEn }: EditorTabProps) {
  const { settings, updateSettings } = useDocRunStore();
  return (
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
  );
}

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Save, Trash2 } from "lucide-react";
import {
  deleteCustomRunner,
  fetchRunners,
  listCustomRunners,
  saveCustomRunner,
  type CustomRunnerFile,
} from "../../lib/ipc";
import { useDocRunStore } from "../../store/docrunStore";
import { SettingRow, ToggleSwitch } from "./SettingsPrimitives";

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


interface SandboxTabProps {
  isEn: boolean;
  onInspectToolchain?: (langId: string) => void;
  onShowToast: (msg: string) => void;
}

export default function SandboxTab({
  isEn,
  onInspectToolchain,
  onShowToast,
}: SandboxTabProps) {
  const {
    settings,
    updateSettings,
    notebookContextMode,
    setNotebookContextMode,
    runners,
    setRunners,
  } = useDocRunStore();

  const [customRunners, setCustomRunners] = useState<CustomRunnerFile[]>([]);
  const [runnerTomlDraft, setRunnerTomlDraft] = useState(
    CUSTOM_RUNNER_TEMPLATES[0].toml
  );
  const [runnerBusy, setRunnerBusy] = useState(false);
  const [runnerMsg, setRunnerMsg] = useState<string | null>(null);

  const refreshCustomRunners = useCallback(async () => {
    try {
      const list = await listCustomRunners();
      setCustomRunners(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshCustomRunners();
  }, [refreshCustomRunners]);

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

  return (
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
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-200">
                      {isEn ? "Local Sandbox Languages" : "本地沙箱语言"}
                    </span>
                    <span className="text-[10px] text-slate-500">
                      {isEn ? "Click for install guide" : "点击查看安装指引"}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {runners.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => onInspectToolchain?.(r.id)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-300 transition hover:border-sky-500/45 hover:text-slate-100"
                        title={
                          r.resolved_program
                            ? `已就绪: ${r.resolved_program}`
                            : "未在 PATH 检测到，点击查看安装指引"
                        }
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            r.installed ? "bg-emerald-400" : "bg-amber-400"
                          }`}
                        />
                        <span>{r.display_name}</span>
                      </button>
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
  );
}

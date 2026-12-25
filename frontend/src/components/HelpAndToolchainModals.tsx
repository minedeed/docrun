import { Check, Copy, Wrench } from "lucide-react";
import type { ToolchainGuide } from "../lib/diagnostics";
import { fetchRunners, type AppStatus, type AppUpdateInfo, type RunnerInfo } from "../lib/ipc";
import { UpdateCheckCard } from "./UpdatePanel";

interface HelpAndToolchainModalsProps {
  activeToolchainGuide: ToolchainGuide | null;
  activeToolchainRunner?: RunnerInfo | null;
  copiedCmd: string | null;
  onCopyCommand: (cmd: string) => void;
  onRefreshRunners: (runners: RunnerInfo[]) => void;
  onCloseToolchain: () => void;
  modal: "shortcuts" | "about" | null;
  onCloseModal: () => void;
  status: AppStatus | null;
  availableUpdate: AppUpdateInfo | null;
  onShowToast: (msg: string) => void;
}

export default function HelpAndToolchainModals({
  activeToolchainGuide,
  activeToolchainRunner,
  copiedCmd,
  onCopyCommand,
  onRefreshRunners,
  onCloseToolchain,
  modal,
  onCloseModal,
  status,
  availableUpdate,
  onShowToast,
}: HelpAndToolchainModalsProps) {
  return (
    <>
      {/* Toolchain Install Guide Modal */}
      {activeToolchainGuide && (
        <div
          className="docrun-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4 backdrop-blur-sm"
          onClick={onCloseToolchain}
        >
          <div
            className="docrun-popover w-full max-w-lg rounded-xl border border-slate-700/80 p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wrench className="h-4 w-4 text-sky-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  {activeToolchainGuide.displayName} 工具链状态与安装指引
                </h3>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  activeToolchainRunner?.installed
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-amber-500/15 text-amber-300"
                }`}
              >
                {activeToolchainRunner?.installed ? "已就绪" : "未安装"}
              </span>
            </div>

            {activeToolchainRunner?.resolved_program && (
              <p className="mt-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 font-mono text-[11px] text-emerald-200">
                已探测到路径：{activeToolchainRunner.resolved_program}
              </p>
            )}

            <p className="mt-2.5 text-xs leading-relaxed text-slate-400">
              {activeToolchainGuide.note}
            </p>

            <div className="mt-4 space-y-2.5 text-xs">
              {(
                [
                  ["Ubuntu / Debian", activeToolchainGuide.ubuntu],
                  ["Arch Linux", activeToolchainGuide.arch],
                  ["Fedora / RHEL", activeToolchainGuide.fedora],
                  ...(activeToolchainGuide.official
                    ? [["官方脚本 / 下载", activeToolchainGuide.official] as const]
                    : []),
                ] as const
              ).map(([distro, cmd]) => (
                <div
                  key={distro}
                  className="rounded-lg border border-slate-800 bg-slate-950/80 p-2.5"
                >
                  <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span>{distro}</span>
                    <button
                      type="button"
                      onClick={() => onCopyCommand(cmd)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-sky-400 hover:bg-slate-800"
                    >
                      {copiedCmd === cmd ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" />
                          <span className="text-emerald-300">已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>复制</span>
                        </>
                      )}
                    </button>
                  </div>
                  <code className="block break-all font-mono text-[11px] text-slate-200">
                    {cmd}
                  </code>
                </div>
              ))}
            </div>

            <div className="mt-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  void fetchRunners().then(onRefreshRunners);
                  onShowToast("已重新探测本机工具链");
                }}
                className="rounded-md border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
              >
                重新探测 PATH
              </button>
              <button
                type="button"
                onClick={onCloseToolchain}
                className="rounded-md bg-sky-500/20 px-3 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/30"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shortcuts / About Modal */}
      {modal && (
        <div
          className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
          onClick={onCloseModal}
        >
          <div
            className="docrun-popover max-h-[86dvh] w-full max-w-md overflow-y-auto rounded-xl border border-slate-700/80 p-4 sm:p-5"
            onClick={(e) => e.stopPropagation()}
          >
            {modal === "shortcuts" ? (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-100">
                  快捷键一览
                </h3>
                <div className="space-y-1.5 text-xs">
                  {[
                    ["Ctrl+K / Ctrl+P", "全局命令面板与全文搜索"],
                    ["Ctrl+F", "当前笔记内查找与替换"],
                    ["Ctrl+N", "新建笔记"],
                    ["Ctrl+O", "打开本地笔记库"],
                    ["Ctrl+S", "立即保存当前笔记"],
                    ["Ctrl+/", "切换渲染 / 纯源码模式"],
                    ["Ctrl+B", "显示 / 隐藏左侧边栏"],
                    ["Ctrl+\\", "显示 / 隐藏右侧阅读器"],
                    ["Ctrl+Enter", "在代码块内运行当前代码"],
                    ["Ctrl+Shift+E", "文本清洗、排序去重与批量正则替换"],
                    ["Ctrl+Shift+G", "表格数据单元格编辑"],
                    ["Ctrl+Shift+L", "超大文件流式查看与拆分合并"],
                    ["Ctrl+Shift+D", "文档同步对比与逐块合并"],
                    ["Ctrl+Shift+M", "自动化宏脚本工作室"],
                    ["Alt+拖动 / Ctrl+D", "源码区列块选择与多光标编辑"],
                    ["Ctrl+F2 / F2", "源码区切换行书签 / 跳转下一书签"],
                    ["Ctrl+滚轮 / Ctrl+= / - / 0", "放大 / 缩小 / 重置全局界面缩放"],
                    ["/", "在正文唤起快捷插入块菜单"],
                    ["[[", "在正文唤起双向链接自动补全"],
                  ].map(([k, desc]) => (
                    <div
                      key={k}
                      className="flex items-center justify-between rounded-md bg-slate-950/60 px-3 py-1.5"
                    >
                      <span className="text-slate-300">{desc}</span>
                      <kbd className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
                        {k}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs text-slate-300">
                <h3 className="text-base font-semibold text-slate-100">
                  DocRun{" "}
                  <span className="font-mono text-xs font-normal text-sky-400">
                    v{status?.version ?? "0.1.0"}
                  </span>
                </h3>
                <p className="leading-relaxed text-slate-400">
                  本地优先的跨端 Markdown 笔记 × 沉浸阅读空间 × 多语言本地沙箱（
                  <span className="text-sky-300">docrun.ink</span>）。
                </p>
                {status && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 font-mono text-[11px] text-slate-300">
                    <div>平台: {status.sandbox.platform}</div>
                    <div>沙箱后端: {status.sandbox.backend}</div>
                    <div>
                      隔离能力: 文件系统{" "}
                      {status.sandbox.fs_isolation ? "✓" : "✗"} · 断网隔离{" "}
                      {status.sandbox.net_isolation ? "✓" : "✗"}
                    </div>
                    {status.sandbox.note && (
                      <div className="mt-1 text-slate-400">
                        {status.sandbox.note}
                      </div>
                    )}
                  </div>
                )}
                <UpdateCheckCard
                  initialInfo={availableUpdate}
                  onShowToast={onShowToast}
                />
              </div>
            )}
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={onCloseModal}
                className="rounded-md bg-sky-500/20 px-3 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/30"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

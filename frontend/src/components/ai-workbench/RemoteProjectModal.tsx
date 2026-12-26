import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Loader2,
  RefreshCw,
  Server,
  Terminal,
  X,
} from "lucide-react";
import {
  aiWbInspectWorkspace,
  aiWbListSshHosts,
  type RemoteSshConfig,
  type SshHostEntry,
  type WorkspaceInfo,
} from "../../lib/ipc";
import type { AiProject } from "../../lib/aiWorkbenchHelpers";

interface RemoteProjectModalProps {
  open: boolean;
  folderId: string | null;
  initialProject?: AiProject | null;
  onClose: () => void;
  onConfirm: (payload: {
    name: string;
    path: string;
    remote: RemoteSshConfig;
    info: WorkspaceInfo;
    folderId: string | null;
    editingProjectId?: string;
  }) => void;
}

export default function RemoteProjectModal({
  open,
  folderId,
  initialProject,
  onClose,
  onConfirm,
}: RemoteProjectModalProps) {
  const [sshHosts, setSshHosts] = useState<SshHostEntry[]>([]);
  const [hostsLoading, setHostsLoading] = useState(false);

  const [host, setHost] = useState("");
  const [remotePath, setRemotePath] = useState("~/");
  const [projectName, setProjectName] = useState("");
  const [user, setUser] = useState("");
  const [port, setPort] = useState("");
  const [identityFile, setIdentityFile] = useState("");
  const [remoteAgyPath, setRemoteAgyPath] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [testing, setTesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [testInfo, setTestInfo] = useState<WorkspaceInfo | null>(null);
  const [testSignature, setTestSignature] = useState<string>("");
  const [localError, setLocalError] = useState<string | null>(null);

  const isEditing = Boolean(initialProject);

  useEffect(() => {
    if (!open) return;
    if (initialProject) {
      setHost(initialProject.remote?.host ?? "");
      setRemotePath(initialProject.path || "~/");
      setProjectName(initialProject.name || "");
      setUser(initialProject.remote?.user ?? "");
      setPort(initialProject.remote?.port ? String(initialProject.remote.port) : "");
      setIdentityFile(initialProject.remote?.identityFile ?? "");
      setRemoteAgyPath(initialProject.remote?.remoteAgyPath ?? "");
      setShowAdvanced(
        Boolean(
          initialProject.remote?.user ||
            initialProject.remote?.port ||
            initialProject.remote?.identityFile ||
            initialProject.remote?.remoteAgyPath
        )
      );
    } else {
      setHost("");
      setRemotePath("~/");
      setProjectName("");
      setUser("");
      setPort("");
      setIdentityFile("");
      setRemoteAgyPath("");
      setShowAdvanced(false);
    }
    setTestInfo(null);
    setTestSignature("");
    setLocalError(null);

    let cancelled = false;
    setHostsLoading(true);
    void aiWbListSshHosts()
      .then((list) => {
        if (!cancelled) setSshHosts(list);
      })
      .catch(() => {
        if (!cancelled) setSshHosts([]);
      })
      .finally(() => {
        if (!cancelled) setHostsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, initialProject]);

  const parsedRemote = useMemo<RemoteSshConfig | null>(() => {
    const cleanHost = host.trim();
    if (!cleanHost) return null;
    const cleanUser = user.trim();
    const portNum = port.trim() ? Number.parseInt(port.trim(), 10) : NaN;
    const cleanPort =
      Number.isInteger(portNum) && portNum > 0 && portNum <= 65535
        ? portNum
        : undefined;
    const cleanKey = identityFile.trim();
    const cleanAgy = remoteAgyPath.trim();
    return {
      host: cleanHost,
      ...(cleanUser ? { user: cleanUser } : {}),
      ...(cleanPort ? { port: cleanPort } : {}),
      ...(cleanKey ? { identityFile: cleanKey } : {}),
      ...(cleanAgy ? { remoteAgyPath: cleanAgy } : {}),
    };
  }, [host, user, port, identityFile, remoteAgyPath]);

  const currentSignature = useMemo(
    () =>
      JSON.stringify({
        remotePath: remotePath.trim(),
        remote: parsedRemote,
      }),
    [remotePath, parsedRemote]
  );

  if (!open) return null;

  const validateInputs = (): { remote: RemoteSshConfig; cleanPath: string } | null => {
    if (!parsedRemote) {
      setLocalError("请填写 SSH 主机地址或 ~/.ssh/config 别名");
      return null;
    }
    const cleanPath = remotePath.trim();
    if (!cleanPath) {
      setLocalError("请填写远程 Linux 项目目录路径（如 ~/projects/app）");
      return null;
    }
    if (port.trim()) {
      const p = Number.parseInt(port.trim(), 10);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        setLocalError("SSH 端口号必须为 1–65535 之间的整数");
        return null;
      }
    }
    setLocalError(null);
    return { remote: parsedRemote, cleanPath };
  };

  const runProbe = async (): Promise<WorkspaceInfo | null> => {
    const valid = validateInputs();
    if (!valid) return null;
    setTesting(true);
    setLocalError(null);
    try {
      const info = await aiWbInspectWorkspace(valid.cleanPath, valid.remote);
      setTestInfo(info);
      setTestSignature(currentSignature);
      return info;
    } catch (err) {
      setLocalError(`探测远程工作区失败：${String(err)}`);
      return null;
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const valid = validateInputs();
    if (!valid) return;
    setSubmitting(true);
    try {
      const info =
        testInfo && testSignature === currentSignature && testInfo.exists
          ? testInfo
          : await runProbe();
      if (!info) return;
      if (!info.exists) {
        setLocalError(info.error || `远程目录不存在或无法连接：${valid.cleanPath}`);
        return;
      }
      const resolvedPath = info.path || valid.cleanPath;
      const finalName =
        projectName.trim() ||
        info.name ||
        resolvedPath.replace(/\/+$/, "").split("/").pop() ||
        valid.remote.host;
      onConfirm({
        name: finalName,
        path: resolvedPath,
        remote: valid.remote,
        info,
        folderId,
        editingProjectId: initialProject?.id,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const isTestFresh = Boolean(testInfo && testSignature === currentSignature);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !testing && !submitting) {
          onClose();
        }
      }}
    >
      <div className="docrun-popover w-full max-w-lg overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/35">
              <Server className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                {isEditing ? "编辑 SSH 远程项目" : "连接 SSH 远程 Linux 项目"}
              </h3>
              <p className="text-[11px] text-slate-400">
                通过本机 SSH 免密直连远端 agy，原生执行命令、@文件检索、Git Diff 与 Worktree
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            title="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5 px-4 py-4">
          {/* Quick Host Chips from ~/.ssh/config */}
          {(hostsLoading || sshHosts.length > 0) && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>从 ~/.ssh/config 快速选择主机</span>
                {hostsLoading && <Loader2 className="h-3 w-3 animate-spin" />}
              </div>
              {sshHosts.length > 0 && (
                <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-slate-800/80 bg-slate-950/50 p-2">
                  {sshHosts.map((item) => {
                    const selected = host.trim() === item.alias;
                    return (
                      <button
                        key={item.alias}
                        type="button"
                        onClick={() => {
                          setHost(item.alias);
                          // Let ~/.ssh/config supply User/Port/IdentityFile automatically unless overridden
                          setUser("");
                          setPort("");
                          setIdentityFile("");
                          setLocalError(null);
                        }}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
                          selected
                            ? "border-emerald-500/60 bg-emerald-500/15 font-medium text-emerald-200"
                            : "border-slate-700/80 bg-slate-900/80 text-slate-300 hover:border-sky-500/50 hover:text-sky-200"
                        }`}
                        title={
                          [
                            item.hostname ? `HostName: ${item.hostname}` : null,
                            item.user ? `User: ${item.user}` : null,
                            item.port ? `Port: ${item.port}` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || item.alias
                        }
                      >
                        <Server className="h-3 w-3 shrink-0 opacity-75" />
                        <span>{item.alias}</span>
                        {item.hostname && item.hostname !== item.alias && (
                          <span className="font-mono text-[10px] text-slate-500">
                            ({item.hostname})
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Host & Remote Directory */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-slate-300">
                SSH 主机 / Config 别名 <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                autoFocus={!isEditing}
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="例如 dev-linux 或 user@192.168.1.50"
                className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-slate-300">
                远程项目目录 <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                value={remotePath}
                onChange={(e) => setRemotePath(e.target.value)}
                placeholder="例如 ~/projects/my-app 或 /srv/app"
                className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
              />
            </div>
          </div>

          {/* Optional Display Name */}
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-300">
              工作区显示名称（可选）
            </label>
            <input
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="留空自动使用远程目录名"
              className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
            />
          </div>

          {/* Collapsible Advanced SSH Options */}
          <div className="rounded-lg border border-slate-800/90 bg-slate-950/40">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-medium text-slate-400 transition hover:text-slate-200"
            >
              <span>高级 SSH 与远端 CLI 设置（用户名 / 端口 / 私钥 / 远端 agy 路径）</span>
              {showAdvanced ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
            {showAdvanced && (
              <div className="grid grid-cols-1 gap-2.5 border-t border-slate-800/80 px-3 py-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-slate-400">
                    用户名（可选，留空遵循 ~/.ssh/config）
                  </label>
                  <input
                    type="text"
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                    placeholder="如 ubuntu / root"
                    className="w-full rounded-md border border-slate-700/80 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-slate-400">
                    端口（可选，默认 22）
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={port}
                    onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, ""))}
                    placeholder="22"
                    className="w-full rounded-md border border-slate-700/80 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-slate-400">
                    私钥文件路径（可选，本机路径）
                  </label>
                  <input
                    type="text"
                    value={identityFile}
                    onChange={(e) => setIdentityFile(e.target.value)}
                    placeholder="如 ~/.ssh/id_ed25519"
                    className="w-full rounded-md border border-slate-700/80 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-slate-400">
                    远程 agy 路径（留空自动探测）
                  </label>
                  <input
                    type="text"
                    value={remoteAgyPath}
                    onChange={(e) => setRemoteAgyPath(e.target.value)}
                    placeholder="如 ~/.local/bin/agy"
                    className="w-full rounded-md border border-slate-700/80 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Connection Diagnostics */}
          {localError && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span className="break-all leading-relaxed">{localError}</span>
            </div>
          )}

          {isTestFresh && testInfo && (
            <div
              className={`space-y-1.5 rounded-lg border px-3 py-2.5 text-[11.5px] ${
                testInfo.exists
                  ? "border-emerald-500/35 bg-emerald-500/8 text-slate-200"
                  : "border-rose-500/40 bg-rose-500/10 text-rose-200"
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium">
                {testInfo.exists ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span className="text-emerald-200">SSH 连接成功，远程目录可用</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span>{testInfo.error || "远程目录不存在或无法访问"}</span>
                  </>
                )}
              </div>

              {testInfo.exists && (
                <div className="space-y-1 pl-5 text-[11px] text-slate-400">
                  <div className="truncate font-mono text-slate-300" title={testInfo.path}>
                    目录：{testInfo.path}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="inline-flex items-center gap-1">
                      <GitBranch className="h-3 w-3 text-sky-400" />
                      {testInfo.is_git_repo
                        ? `Git 仓库 · ${testInfo.branch || "HEAD"}${
                            testInfo.dirty_count > 0
                              ? `（${testInfo.dirty_count} 处变更）`
                              : ""
                          }`
                        : "普通目录（非 Git 仓库）"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Terminal className="h-3 w-3 shrink-0" />
                    {testInfo.remote_agy_path ? (
                      <span className="truncate font-mono text-emerald-300" title={testInfo.remote_agy_path}>
                        远程 agy 已就绪：{testInfo.remote_agy_path}
                      </span>
                    ) : (
                      <span className="text-amber-300">
                        未在常见 PATH 中检测到远程 agy，请在高级设置中填写路径或在远端安装 agy
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
            <button
              type="button"
              disabled={testing || submitting}
              onClick={() => void runProbe()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-sky-500/50 hover:text-sky-200 disabled:opacity-50"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>{testing ? "正在测试 SSH…" : "测试连接"}</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="rounded-lg border border-slate-700/80 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={testing || submitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 px-3.5 py-1.5 text-xs font-medium text-sky-100 ring-1 ring-sky-500/45 transition hover:bg-sky-500/30 disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{isEditing ? "保存远程配置" : "添加远程项目"}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

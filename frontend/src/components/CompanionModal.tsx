import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  Laptop,
  Link2,
  Loader2,
  Play,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Square,
  Terminal,
  Wifi,
} from "lucide-react";
import { generateQrMatrix } from "../lib/qrcode";
import RemoteLinkPanel from "./RemoteLinkPanel";
import {
  acpRegisterDocrunMcp,
  companionGetStatus,
  companionStart,
  companionStop,
  companionTestConnection,
  getCompanionClientConfig,
  isTauriRuntime,
  setCompanionClientConfig,
  type AppStatus,
  type CompanionStatus,
} from "../lib/ipc";

interface CompanionModalProps {
  open: boolean;
  onClose: () => void;
  onCompanionChanged: () => void;
  initialPairUri?: string | null;
  onConsumeInitialPairUri?: () => void;
  onOpenRemoteAiWorkbench?: () => void;
}

export default function CompanionModal({
  open,
  onClose,
  onCompanionChanged,
  initialPairUri,
  onConsumeInitialPairUri,
  onOpenRemoteAiWorkbench,
}: CompanionModalProps) {
  const isDesktop = isTauriRuntime();
  const [tab, setTab] = useState<"remote" | "host" | "client" | "sync">(
    "remote"
  );

  // Desktop Host state
  const [hostStatus, setHostStatus] = useState<CompanionStatus | null>(null);
  const [portInput, setPortInput] = useState("17395");
  const [hostBusy, setHostBusy] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [agyMcpBusy, setAgyMcpBusy] = useState(false);
  const [agyMcpNotice, setAgyMcpNotice] = useState<string | null>(null);

  // Mobile / Remote Client state
  const [clientUrl, setClientUrl] = useState("");
  const [clientToken, setClientToken] = useState("");
  const [clientTesting, setClientTesting] = useState(false);
  const [clientConnected, setClientConnected] = useState<AppStatus | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialPairUri) {
      setTab("remote");
    }
    const saved = getCompanionClientConfig();
    if (saved) {
      setClientUrl(saved.url);
      setClientToken(saved.token);
    }
    if (isDesktop) {
      void companionGetStatus()
        .then((s) => {
          setHostStatus(s);
          setPortInput(String(s.port || 17395));
        })
        .catch(() => {});
    }
  }, [open, isDesktop]);

  const qrMatrix = useMemo(() => {
    const url = hostStatus?.web_url;
    if (!hostStatus?.running || !url) return null;
    try {
      return generateQrMatrix(url);
    } catch {
      return null;
    }
  }, [hostStatus?.running, hostStatus?.web_url]);

  if (!open) return null;

  const copyText = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore
    }
  };

  const handleToggleHost = async () => {
    setHostBusy(true);
    setHostError(null);
    try {
      if (hostStatus?.running) {
        const next = await companionStop();
        setHostStatus(next);
      } else {
        const parsedPort = Number(portInput) || 17395;
        const next = await companionStart(parsedPort);
        setHostStatus(next);
      }
    } catch (err) {
      setHostError(String(err));
    } finally {
      setHostBusy(false);
    }
  };

  const handleTestAndSaveClient = async () => {
    const url = clientUrl.trim().replace(/\/+$/, "");
    const token = clientToken.trim();
    if (!url || !token) {
      setClientError("请填写桌面伴侣地址与配对令牌。");
      return;
    }
    setClientTesting(true);
    setClientError(null);
    try {
      const status = await companionTestConnection(url, token);
      setCompanionClientConfig({ url, token });
      setClientConnected(status);
      onCompanionChanged();
    } catch (err) {
      setClientConnected(null);
      setClientError(`连接失败: ${String(err)}`);
    } finally {
      setClientTesting(false);
    }
  };

  const handleDisconnectClient = () => {
    setCompanionClientConfig(null);
    setClientConnected(null);
    setClientError(null);
    onCompanionChanged();
  };

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 sm:h-auto sm:max-h-[88vh] sm:max-w-xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-col gap-2.5 border-b border-slate-800 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex items-center gap-2">
            <Wifi className="h-4 w-4 shrink-0 text-sky-400" />
            <h3 className="whitespace-nowrap text-sm font-semibold text-slate-100">
              跨端协同：桌面伴侣与同步
            </h3>
          </div>
          <div className="grid grid-cols-4 gap-0.5 rounded-lg border border-slate-800 bg-slate-950/70 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setTab("remote")}
              className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1.5 transition sm:px-2.5 ${
                tab === "remote"
                  ? "bg-sky-500/20 font-medium text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Link2 className="h-3 w-3 shrink-0" />
              <span>5G 联机</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("host")}
              className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1.5 transition sm:px-2.5 ${
                tab === "host"
                  ? "bg-sky-500/20 font-medium text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Laptop className="h-3 w-3 shrink-0" />
              <span>局域网宿主</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("client")}
              className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1.5 transition sm:px-2.5 ${
                tab === "client"
                  ? "bg-sky-500/20 font-medium text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Smartphone className="h-3 w-3 shrink-0" />
              <span>局域网连接</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("sync")}
              className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1.5 transition sm:px-2.5 ${
                tab === "sync"
                  ? "bg-sky-500/20 font-medium text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <RefreshCw className="h-3 w-3 shrink-0" />
              <span>跨端同步</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs text-slate-300 sm:p-5">
          {tab === "remote" ? (
            <RemoteLinkPanel
              initialPairUri={initialPairUri}
              onConsumeInitialPairUri={onConsumeInitialPairUri}
              onOpenRemoteAiWorkbench={onOpenRemoteAiWorkbench}
              onCloseModal={onClose}
            />
          ) : tab === "host" ? (
            <div className="space-y-4">
              <p className="leading-relaxed text-slate-400">
                开启后，同一 Wi-Fi 下的手机/平板 DocRun 客户端可凭随机令牌安全连回本机，直接复用本机的{" "}
                <span className="text-slate-200">
                  Python / C / C++ / Rust / Go / Bash
                </span>{" "}
                本地断网沙箱，零云端服务器即可在手机上编译运行任意语言。
              </p>

              {!isDesktop ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-amber-200">
                  当前非 Tauri 桌面端环境。请在 Linux / macOS / Windows 桌面端打开 DocRun 以启动伴侣宿主服务。
                </div>
              ) : (
                <>
                  <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          hostStatus?.running
                            ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                            : "bg-slate-600"
                        }`}
                      />
                      <div>
                        <div className="font-medium text-slate-100">
                          {hostStatus?.running
                            ? "局域网桌面伴侣运行中"
                            : "局域网桌面伴侣未启动（默认关闭）"}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          远程请求强制断网沙箱 + 随机令牌鉴权
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {!hostStatus?.running && (
                        <input
                          type="number"
                          value={portInput}
                          onChange={(e) => setPortInput(e.target.value)}
                          className="w-20 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
                          title="监听端口"
                        />
                      )}
                      <button
                        type="button"
                        disabled={hostBusy}
                        onClick={() => void handleToggleHost()}
                        className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                          hostStatus?.running
                            ? "bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40 hover:bg-rose-500/30"
                            : "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"
                        }`}
                      >
                        {hostStatus?.running ? (
                          <>
                            <Square className="h-3.5 w-3.5" />
                            <span>停止服务</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            <span>开启伴侣</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {hostError && (
                    <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-200">
                      {hostError}
                    </div>
                  )}

                  {hostStatus?.running && (
                    <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3.5">
                      {hostStatus.web_url && (
                        <div className="flex flex-col items-center gap-3 rounded-xl border border-sky-500/25 bg-slate-950/75 p-3 sm:flex-row">
                          {qrMatrix && (
                            <div className="shrink-0 rounded-lg bg-white p-2 shadow-sm">
                              <svg
                                width={128}
                                height={128}
                                viewBox={`0 0 ${qrMatrix.length + 2} ${qrMatrix.length + 2}`}
                                shapeRendering="crispEdges"
                              >
                                <rect
                                  width={qrMatrix.length + 2}
                                  height={qrMatrix.length + 2}
                                  fill="#ffffff"
                                />
                                {qrMatrix.map((row, r) =>
                                  row.map((dark, c) =>
                                    dark ? (
                                      <rect
                                        key={`${r}-${c}`}
                                        x={c + 1}
                                        y={r + 1}
                                        width={1}
                                        height={1}
                                        fill="#0f172a"
                                      />
                                    ) : null
                                  )
                                )}
                              </svg>
                            </div>
                          )}
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-300">
                              <QrCode className="h-3.5 w-3.5" />
                              <span>安卓 / 手机浏览器扫码直连（免装安装包）</span>
                            </div>
                            <p className="text-[11px] leading-relaxed text-slate-400">
                              手机连接同一局域网后扫码，自动配对并实时同步本机笔记库、全语言代码沙箱与纯净阅读器；在浏览器菜单点击「添加到主屏幕」即可像原生应用一样全屏使用。
                            </p>
                            {!hostStatus.web_available && (
                              <p className="text-[11px] text-amber-300">
                                提示：当前未检测到 <code>frontend/dist</code>，先在根目录运行一次 <code>pnpm build</code> 即可直接通过扫码访问完整手机网页端。
                              </p>
                            )}
                            <CopyRow
                              label="手机一键直连网址"
                              value={hostStatus.web_url}
                              copied={copiedKey === "web_url"}
                              onCopy={() =>
                                void copyText("web_url", hostStatus.web_url ?? "")
                              }
                            />
                          </div>
                        </div>
                      )}
                      <CopyRow
                        label="局域网接口地址"
                        value={hostStatus.lan_url ?? hostStatus.local_url ?? ""}
                        copied={copiedKey === "url"}
                        onCopy={() =>
                          void copyText(
                            "url",
                            hostStatus.lan_url ?? hostStatus.local_url ?? ""
                          )
                        }
                      />
                      <CopyRow
                        label="配对令牌"
                        value={hostStatus.token ?? ""}
                        copied={copiedKey === "token"}
                        onCopy={() =>
                          void copyText("token", hostStatus.token ?? "")
                        }
                      />

                      {/* Built-in Local MCP Server (JSON-RPC 2.0 Streamable HTTP) */}
                      <div className="space-y-2 rounded-xl border border-violet-500/30 bg-violet-500/5 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs font-semibold text-violet-300">
                            内置本地 MCP Server（Claude Code / Cursor / Antigravity）
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={agyMcpBusy}
                              onClick={async () => {
                                const mcpUrl = `${(hostStatus.local_url ?? `http://127.0.0.1:${hostStatus.port}`).replace(/\/+$/, "")}/mcp`;
                                setAgyMcpBusy(true);
                                setAgyMcpNotice(null);
                                try {
                                  const msg = await acpRegisterDocrunMcp(
                                    mcpUrl,
                                    hostStatus.token ?? ""
                                  );
                                  setAgyMcpNotice(msg);
                                } catch (err) {
                                  setAgyMcpNotice(`注册失败：${String(err)}`);
                                } finally {
                                  setAgyMcpBusy(false);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                              title="自动执行 agy mcp add 将当前 DocRun MCP 注册到本机 Antigravity CLI"
                            >
                              {agyMcpBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Terminal className="h-3 w-3" />
                              )}
                              <span>一键注册到 agy CLI</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const mcpUrl = `${(hostStatus.local_url ?? `http://127.0.0.1:${hostStatus.port}`).replace(/\/+$/, "")}/mcp`;
                                const snippet = JSON.stringify(
                                  {
                                    mcpServers: {
                                      docrun: {
                                        type: "http",
                                        url: mcpUrl,
                                        headers: {
                                          Authorization: `Bearer ${hostStatus.token ?? ""}`,
                                        },
                                      },
                                    },
                                  },
                                  null,
                                  2
                                );
                                void copyText("mcp_json", snippet);
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/15 px-2 py-1 text-[11px] font-medium text-violet-200 transition hover:bg-violet-500/25"
                            >
                              {copiedKey === "mcp_json" ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-400" />
                                  <span>已复制配置 JSON</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  <span>复制 MCP 配置 JSON</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                        {agyMcpNotice && (
                          <div className="rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-[11px] text-slate-200">
                            {agyMcpNotice}
                          </div>
                        )}
                        <CopyRow
                          label="MCP 端点 (POST /mcp)"
                          value={`${(hostStatus.local_url ?? `http://127.0.0.1:${hostStatus.port}`).replace(/\/+$/, "")}/mcp`}
                          copied={copiedKey === "mcp_url"}
                          onCopy={() =>
                            void copyText(
                              "mcp_url",
                              `${(hostStatus.local_url ?? `http://127.0.0.1:${hostStatus.port}`).replace(/\/+$/, "")}/mcp`
                            )
                          }
                        />
                        <div className="flex flex-wrap gap-1 pt-0.5 font-mono text-[10px] text-slate-400">
                          {[
                            "vault_search",
                            "vault_read_note",
                            "vault_write_note",
                            "vault_list_notes",
                            "vault_list_tags",
                            "vault_get_backlinks",
                            "reader_list_highlights",
                            "sandbox_run_code",
                          ].map((tool) => (
                            <span
                              key={tool}
                              className="rounded border border-slate-800 bg-slate-950/70 px-1.5 py-0.5 text-violet-200/85"
                            >
                              {tool}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : tab === "client" ? (
            <div className="space-y-4">
              <p className="leading-relaxed text-slate-400">
                在手机/平板或浏览器中连接你电脑的 DocRun 桌面端。未连接时，
                <span className="text-emerald-300">JavaScript 代码仍可通过内置离线 Web Worker 直接本地运行</span>。
              </p>

              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">
                    桌面伴侣地址
                  </label>
                  <input
                    type="text"
                    value={clientUrl}
                    onChange={(e) => setClientUrl(e.target.value)}
                    placeholder="例如：http://192.168.1.100:17395"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">
                    配对令牌 (Token)
                  </label>
                  <input
                    type="text"
                    value={clientToken}
                    onChange={(e) => setClientToken(e.target.value)}
                    placeholder="粘贴桌面端生成的 16 位令牌"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              {clientError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-200">
                  {clientError}
                </div>
              )}

              {clientConnected && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-emerald-200">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>
                    已配对至 {clientConnected.app}（{clientConnected.sandbox.platform} ·{" "}
                    {clientConnected.sandbox.backend}）
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={handleDisconnectClient}
                  className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                >
                  清除配对
                </button>
                <button
                  type="button"
                  disabled={clientTesting}
                  onClick={() => void handleTestAndSaveClient()}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-500/20 px-3.5 py-1.5 font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>{clientTesting ? "测试连接中..." : "测试并保存配对"}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 leading-relaxed text-slate-400">
              <p>
                DocRun 的笔记仓库（Vault）采用 <strong className="text-slate-200">100% 纯本地文件 + 统一 POSIX 相对路径（/）</strong>，天然兼容任意跨端同步工具，绝不绑架你的数据：
              </p>
              <div className="space-y-2">
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                  <div className="font-medium text-slate-200">
                    1. Syncthing（推荐 · 局域网/全平台免服务器实时同步）
                  </div>
                  <p className="mt-1 text-[11px]">
                    直接共享你的 Vault 文件夹即可。建议在 <code>.stignore</code> 中忽略{" "}
                    <code>.docrun/index.sqlite*</code>（打开时自动毫秒级重建），保留{" "}
                    <code>.docrun/reader/</code> 与 <code>.docrun/runners/</code> 实现阅读批注与自定义语言跨端同步。
                  </p>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                  <div className="font-medium text-slate-200">
                    2. Git（适合程序员与版本追溯）
                  </div>
                  <p className="mt-1 text-[11px]">
                    在 Vault 根目录 <code>git init</code>，将 <code>.docrun/index.sqlite*</code> 加入{" "}
                    <code>.gitignore</code>，即可用 GitHub / Gitea 跨 Linux / macOS / Windows 同步。
                  </p>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                  <div className="font-medium text-slate-200">
                    3. WebDAV / Nextcloud / iCloud Drive / OneDrive
                  </div>
                  <p className="mt-1 text-[11px]">
                    直接把网盘本地同步目录设为 DocRun Vault 即可，图片均以 <code>assets/...</code> 相对路径引用，多端打开零断图。
                  </p>
                </div>
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3">
                  <div className="font-medium text-sky-200">
                    4. 浏览器剪藏扩展（Web Clipper · 免验证码剪藏已登录页面）
                  </div>
                  <p className="mt-1 text-[11px] text-slate-300">
                    在 Chrome / Edge 扩展管理开启「开发者模式」并加载仓库中的{" "}
                    <code>extensions/web-clipper</code> 目录，填入上方本机地址与配对 Token，即可通过{" "}
                    <code>POST /api/clip</code> 将公众号、知乎、付费专栏或内网文档的已渲染 DOM 一键剪藏到 DocRun 阅读器或{" "}
                    <code>Clippings/</code> 笔记目录。
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end border-t border-slate-800 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

function CopyRow({
  label,
  value,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
        <span>{label}</span>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 text-sky-400 hover:underline"
        >
          {copied ? (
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
      <div className="rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-emerald-200">
        {value}
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Laptop,
  Link2,
  Loader2,
  Play,
  QrCode,
  RefreshCw,
  ScanLine,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Square,
  Terminal,
  Trash2,
  Unplug,
  Wifi,
  X,
} from "lucide-react";
import { generateQrMatrix } from "../lib/qrcode";
import {
  androidScanQrCode,
  hasAndroidNativeCamera,
  isMobilePlatform,
  isTauriRuntime,
  onRemoteLinkClientStatus,
  onRemoteLinkHostStatus,
  onRemoteLinkPairProgress,
  remoteLinkClientConnect,
  remoteLinkClientDisconnect,
  remoteLinkClientPair,
  remoteLinkClientRefreshOnline,
  remoteLinkClientRemoveHost,
  remoteLinkClientStatus,
  remoteLinkGetPrefs,
  remoteLinkHostCreatePairing,
  remoteLinkHostDisconnectPeer,
  remoteLinkHostRespondApproval,
  remoteLinkHostRevokePeer,
  remoteLinkHostStart,
  remoteLinkHostStatus,
  remoteLinkHostStop,
  remoteLinkSavePrefs,
  remoteLinkSetDeviceName,
  type PairProgressEvent,
  type RemoteClientStatus,
  type RemoteHostStatus,
} from "../lib/ipc";

interface RemoteLinkPanelProps {
  initialPairUri?: string | null;
  onConsumeInitialPairUri?: () => void;
  onOpenRemoteAiWorkbench?: () => void;
  onCloseModal?: () => void;
}

function formatTransportBadge(
  transport: string,
  rttMs?: number | null,
  detail?: string | null
): {
  label: string;
  cls: string;
} {
  if (transport === "lan") {
    return {
      label: "🟢 局域网直连",
      cls: "border-emerald-500/35 bg-emerald-500/15 text-emerald-300",
    };
  }
  if (transport === "p2p") {
    const parts: string[] = [];
    if (detail) parts.push(detail);
    if (typeof rttMs === "number") parts.push(`${rttMs}ms`);
    return {
      label:
        parts.length > 0
          ? `🟢 P2P 直连 (${parts.join(" · ")})`
          : "🟢 P2P 直连",
      cls: "border-emerald-500/35 bg-emerald-500/15 text-emerald-300",
    };
  }
  if (transport === "relay") {
    return {
      label: "🟡 加密中继 (5G)",
      cls: "border-amber-500/35 bg-amber-500/15 text-amber-200",
    };
  }
  return {
    label: "未联机",
    cls: "border-slate-700 bg-slate-800/70 text-slate-400",
  };
}

export default function RemoteLinkPanel({
  initialPairUri,
  onConsumeInitialPairUri,
  onOpenRemoteAiWorkbench,
  onCloseModal,
}: RemoteLinkPanelProps) {
  const isTauri = isTauriRuntime();
  const isMobile = isMobilePlatform();
  const [roleView, setRoleView] = useState<"host" | "client">(
    isMobile ? "client" : "host"
  );

  // Host state
  const [hostStatus, setHostStatus] = useState<RemoteHostStatus | null>(null);
  const [hostBusy, setHostBusy] = useState(false);
  const [pairGenBusy, setPairGenBusy] = useState(false);
  const [hostErr, setHostErr] = useState<string | null>(null);

  // Client state
  const [clientStatus, setClientStatus] = useState<RemoteClientStatus | null>(
    null
  );
  const [pairInput, setPairInput] = useState("");
  const [pairBusy, setPairBusy] = useState(false);
  const [pairProgress, setPairProgress] = useState<PairProgressEvent | null>(
    null
  );
  const [clientBusyHostId, setClientBusyHostId] = useState<string | null>(null);
  const [refreshingOnline, setRefreshingOnline] = useState(false);
  const [clientErr, setClientErr] = useState<string | null>(null);
  const [clientNotice, setClientNotice] = useState<string | null>(null);

  // Shared prefs & helpers
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [autoStartHost, setAutoStartHost] = useState(true);
  const [autoStartBusy, setAutoStartBusy] = useState(false);
  const [relayUrlInput, setRelayUrlInput] = useState(
    "https://docrun.ink/relay"
  );
  const [p2pEnabled, setP2pEnabled] = useState(true);
  const [stunInput, setStunInput] = useState("");
  const [deviceNameInput, setDeviceNameInput] = useState("");
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const canNativeScan = isMobile && hasAndroidNativeCamera();

  const loadAll = useCallback(async () => {
    if (!isTauri) return;
    const [prefs, hs, cs] = await Promise.all([
      remoteLinkGetPrefs().catch(() => null),
      remoteLinkHostStatus().catch(() => null),
      remoteLinkClientStatus().catch(() => null),
    ]);
    if (prefs) {
      setAutoStartHost(prefs.auto_start_host ?? true);
      setRelayUrlInput(prefs.relay_url);
      setP2pEnabled(prefs.p2p_enabled ?? true);
      setStunInput((prefs.stun_servers ?? []).join(", "));
    }
    if (hs) {
      setHostStatus(hs);
      if (!isMobile) setDeviceNameInput(hs.host_name);
    }
    if (cs) {
      setClientStatus(cs);
      if (isMobile) setDeviceNameInput(cs.device_name);
      if (cs.saved_hosts.length > 0) {
        void remoteLinkClientRefreshOnline()
          .then(setClientStatus)
          .catch(() => {});
      }
    }
  }, [isTauri, isMobile]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!isTauri) return;
    let active = true;
    const unsubs: Array<() => void> = [];
    void onRemoteLinkHostStatus((st) => {
      if (active) setHostStatus(st);
    }).then((u) => unsubs.push(u));
    void onRemoteLinkClientStatus((st) => {
      if (active) setClientStatus(st);
    }).then((u) => unsubs.push(u));
    void onRemoteLinkPairProgress((prog) => {
      if (active) setPairProgress(prog);
    }).then((u) => unsubs.push(u));
    return () => {
      active = false;
      for (const u of unsubs) u();
    };
  }, [isTauri]);

  // Countdown tick for active 6-char pairing code
  useEffect(() => {
    if (!hostStatus?.active_pairing) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hostStatus?.active_pairing]);

  // Handle incoming deep link `docrun://pair?...`
  useEffect(() => {
    if (!initialPairUri) return;
    setRoleView("client");
    setPairInput(initialPairUri);
    onConsumeInitialPairUri?.();
  }, [initialPairUri, onConsumeInitialPairUri]);

  const qrMatrix = useMemo(() => {
    const uri = hostStatus?.active_pairing?.qr_uri;
    if (!uri) return null;
    try {
      return generateQrMatrix(uri);
    } catch {
      return null;
    }
  }, [hostStatus?.active_pairing?.qr_uri]);

  const pairRemainSec = hostStatus?.active_pairing
    ? Math.max(
        0,
        Math.floor((hostStatus.active_pairing.expires_at - nowTick) / 1000)
      )
    : 0;

  const copyVal = async (key: string, val: string) => {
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
    setHostErr(null);
    try {
      if (hostStatus?.running) {
        const next = await remoteLinkHostStop();
        setHostStatus(next);
      } else {
        const next = await remoteLinkHostStart(relayUrlInput);
        setHostStatus(next);
      }
    } catch (e) {
      setHostErr(String(e));
    } finally {
      setHostBusy(false);
    }
  };

  const handleToggleAutoStartHost = async (nextEnabled: boolean) => {
    setAutoStartBusy(true);
    setHostErr(null);
    const prev = autoStartHost;
    setAutoStartHost(nextEnabled);
    try {
      const cur = await remoteLinkGetPrefs();
      const saved = await remoteLinkSavePrefs({
        ...cur,
        auto_start_host: nextEnabled,
      });
      setAutoStartHost(saved.auto_start_host);
      if (nextEnabled && !hostStatus?.running) {
        const next = await remoteLinkHostStart(saved.relay_url);
        setHostStatus(next);
      }
    } catch (e) {
      setAutoStartHost(prev);
      setHostErr(String(e));
    } finally {
      setAutoStartBusy(false);
    }
  };

  const handleCreatePairing = async () => {
    setPairGenBusy(true);
    setHostErr(null);
    try {
      await remoteLinkHostCreatePairing();
      const next = await remoteLinkHostStatus();
      if (next) setHostStatus(next);
    } catch (e) {
      setHostErr(String(e));
    } finally {
      setPairGenBusy(false);
    }
  };

  const handleRespondApproval = async (requestId: string, approve: boolean) => {
    setHostErr(null);
    try {
      const next = await remoteLinkHostRespondApproval(requestId, approve);
      setHostStatus(next);
    } catch (e) {
      setHostErr(String(e));
    }
  };

  const handleStartPair = async (overrideInput?: string) => {
    const val = (overrideInput ?? pairInput).trim();
    if (!val) {
      setClientErr("请先扫码或输入电脑端生成的 6 位配对码");
      return;
    }
    setPairBusy(true);
    setClientErr(null);
    setClientNotice(null);
    setPairProgress(null);
    try {
      const res = await remoteLinkClientPair(val, relayUrlInput);
      setPairInput("");
      setPairProgress(null);
      setClientNotice(`已绑定「${res.host_name}」并建立端到端加密联机`);
      const next = await remoteLinkClientStatus();
      if (next) setClientStatus(next);
    } catch (e) {
      setPairProgress(null);
      setClientErr(String(e));
    } finally {
      setPairBusy(false);
    }
  };

  const handleScanQr = async () => {
    setClientErr(null);
    const res = await androidScanQrCode();
    if (!res.ok) {
      if (!res.cancelled && res.error) {
        setClientErr(res.error);
      }
      return;
    }
    const scanned = (res.text ?? "").trim();
    if (!scanned) return;
    setPairInput(scanned);
    await handleStartPair(scanned);
  };

  const handleConnectHost = async (hostId: string) => {
    setClientBusyHostId(hostId);
    setClientErr(null);
    setClientNotice(null);
    try {
      const next = await remoteLinkClientConnect(hostId);
      setClientStatus(next);
      if (next.connected) {
        setClientNotice(`已一键联机到「${next.host_name ?? hostId}」`);
      }
    } catch (e) {
      setClientErr(String(e));
    } finally {
      setClientBusyHostId(null);
    }
  };

  const handleDisconnectClient = async () => {
    setClientErr(null);
    try {
      const next = await remoteLinkClientDisconnect();
      setClientStatus(next);
    } catch (e) {
      setClientErr(String(e));
    }
  };

  const handleRefreshOnline = async () => {
    setRefreshingOnline(true);
    try {
      const next = await remoteLinkClientRefreshOnline();
      setClientStatus(next);
    } finally {
      setRefreshingOnline(false);
    }
  };

  const handleSaveAdvanced = async () => {
    setSavingPrefs(true);
    try {
      const cur = await remoteLinkGetPrefs();
      const parsedStuns = stunInput
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await remoteLinkSavePrefs({
        ...cur,
        relay_url: relayUrlInput.trim() || "https://docrun.ink/relay",
        p2p_enabled: p2pEnabled,
        stun_servers: parsedStuns,
      });
      if (deviceNameInput.trim()) {
        await remoteLinkSetDeviceName(deviceNameInput.trim());
      }
      await loadAll();
      setClientNotice("设置已保存");
    } catch (e) {
      setClientErr(String(e));
    } finally {
      setSavingPrefs(false);
    }
  };

  if (!isTauri) {
    return (
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
        当前运行在浏览器预览模式。请在 DocRun 桌面端或 Android App 中使用 5G 远程联机配对功能。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Mode switcher: Desktop defaults to Host, Mobile defaults to Client (Desktop can also test Client) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11.5px] leading-relaxed text-slate-400">
          扫码或输入 6 位码绑定后，手机在{" "}
          <span className="text-slate-200">5G 公网 / 跨 Wi-Fi / 局域网</span>{" "}
          下均可一键联机操控电脑端 CLI（端到端加密，中继零知识）。
        </p>
        {!isMobile && (
          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950/80 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setRoleView("host")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                roleView === "host"
                  ? "bg-sky-500/20 text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Laptop className="h-3 w-3" />
              <span>被控电脑</span>
            </button>
            <button
              type="button"
              onClick={() => setRoleView("client")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                roleView === "client"
                  ? "bg-sky-500/20 text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Smartphone className="h-3 w-3" />
              <span>连接其他主机</span>
            </button>
          </div>
        )}
      </div>

      {/* ================== HOST VIEW (Desktop) ================== */}
      {roleView === "host" ? (
        <div className="space-y-3.5">
          {/* Host master switch */}
          <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-950/75 p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  hostStatus?.running
                    ? hostStatus.relay_connected
                      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                      : "bg-amber-400"
                    : "bg-slate-600"
                }`}
              />
              <div>
                <div className="text-xs font-semibold text-slate-100">
                  {hostStatus?.running
                    ? hostStatus.relay_connected
                      ? `远程联机在线 · ${hostStatus.host_name}`
                      : `已启动（正在连接中继…）`
                    : "远程联机未开启"}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {hostStatus?.running
                    ? `中继: ${hostStatus.relay_url}${
                        hostStatus.lan_hints.length > 0
                          ? ` · 局域网: ${hostStatus.lan_hints[0]}`
                          : ""
                      }`
                    : "开启后支持手机 5G 随时连回本机 AI 工作台与 CLI"}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={hostBusy}
                onClick={() => void handleToggleHost()}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  hostStatus?.running
                    ? "bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                    : "bg-sky-600 text-white hover:bg-sky-500"
                }`}
              >
                {hostBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : hostStatus?.running ? (
                  <Square className="h-3 w-3" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
                <span>{hostStatus?.running ? "停止服务" : "开启联机"}</span>
              </button>
            </div>
          </div>

          {/* Auto-start toggle */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-slate-950/55 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-200">
                启动 DocRun 时自动开启远程联机
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                默认开启；每次打开桌面端自动保持在线，手机 5G 随时一键直连
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoStartHost}
              aria-label="启动 DocRun 时自动开启远程联机"
              disabled={autoStartBusy}
              onClick={() => void handleToggleAutoStartHost(!autoStartHost)}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-60 ${
                autoStartHost ? "bg-sky-500" : "bg-slate-700"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                  autoStartHost ? "translate-x-4.5" : "translate-x-1"
                }`}
              />
            </button>
          </div>

          {hostErr && (
            <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-200">
              {hostErr}
            </div>
          )}
          {hostStatus?.last_error && !hostStatus.relay_connected && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
              {hostStatus.last_error}
            </div>
          )}

          {/* Pending Pair Approval Requests */}
          {hostStatus && hostStatus.pending_approvals.length > 0 && (
            <div className="space-y-2">
              {hostStatus.pending_approvals.map((req) => (
                <div
                  key={req.request_id}
                  className="rounded-xl border border-amber-500/50 bg-amber-500/12 p-3.5 shadow-lg"
                >
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-amber-200">
                        新设备请求绑定：{req.device_name}
                      </div>
                      <div className="mt-1 text-[11px] text-amber-100/80">
                        请确认手机端显示的安全核对码与下方完全一致后再点击允许：
                      </div>
                      <div className="mt-2 inline-flex items-center gap-2 rounded-lg border border-amber-400/40 bg-slate-950/80 px-3 py-1.5 font-mono text-base font-bold tracking-[0.25em] text-amber-300">
                        {req.sas_code}
                      </div>
                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void handleRespondApproval(req.request_id, true)
                          }
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                        >
                          允许绑定
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleRespondApproval(req.request_id, false)
                          }
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                        >
                          拒绝
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Add New Device: QR + 6-digit Pairing Code */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <QrCode className="h-3.5 w-3.5 text-sky-400" />
                <span>添加手机 / 平板（扫码或 6 位配对码）</span>
              </div>
              <button
                type="button"
                disabled={pairGenBusy}
                onClick={() => void handleCreatePairing()}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/25"
              >
                {pairGenBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                <span>
                  {hostStatus?.active_pairing && pairRemainSec > 0
                    ? "刷新配对码"
                    : "生成配对二维码"}
                </span>
              </button>
            </div>

            {hostStatus?.active_pairing && pairRemainSec > 0 ? (
              <div className="mt-3 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                {qrMatrix && (
                  <div className="shrink-0 rounded-xl bg-white p-2 shadow-lg">
                    <svg
                      width="184"
                      height="184"
                      viewBox={`-4 -4 ${qrMatrix.length + 8} ${qrMatrix.length + 8}`}
                      shapeRendering="crispEdges"
                    >
                      <rect
                        x="-4"
                        y="-4"
                        width={qrMatrix.length + 8}
                        height={qrMatrix.length + 8}
                        fill="#ffffff"
                      />
                      {qrMatrix.map((row, y) =>
                        row.map((cell, x) =>
                          cell ? (
                            <rect
                              key={`${x}-${y}`}
                              x={x}
                              y={y}
                              width="1"
                              height="1"
                              fill="#000000"
                            />
                          ) : null
                        )
                      )}
                    </svg>
                  </div>
                )}
                <div className="w-full min-w-0 flex-1 space-y-2.5 text-center sm:text-left">
                  <div>
                    <div className="text-[11px] text-slate-400">
                      6 位临时配对码（剩余 {Math.floor(pairRemainSec / 60)}:
                      {String(pairRemainSec % 60).padStart(2, "0")}）
                    </div>
                    <div className="mt-1 flex items-center justify-center gap-2 sm:justify-start">
                      <span className="rounded-lg border border-sky-500/35 bg-slate-900 px-3.5 py-1.5 font-mono text-xl font-bold tracking-[0.28em] text-sky-300">
                        {hostStatus.active_pairing.code}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void copyVal("code", hostStatus.active_pairing!.code)
                        }
                        className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 hover:bg-slate-800"
                        title="复制 6 位配对码"
                      >
                        {copiedKey === "code" ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    在手机 DocRun 中打开「远程联机」→ 点击「扫码绑定」对准左侧二维码，或在无摄像头设备上直接输入上方 6 位码；收到请求后在此处点「允许绑定」即可永久绑定。
                  </p>
                </div>
              </div>
            ) : (
              <div className="mt-2.5 text-[11px] text-slate-500">
                点击右上角「生成配对二维码」，系统将通过 <span className="font-mono text-slate-400">docrun.ink/relay</span> 注册一个 5 分钟有效的临时配对码。
              </div>
            )}
          </div>

          {/* Authorized Devices List */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span>
                  已授权手机 / 设备（{hostStatus?.authorized_peers.length ?? 0}）
                </span>
              </div>
            </div>

            {!hostStatus || hostStatus.authorized_peers.length === 0 ? (
              <div className="py-3 text-center text-[11px] text-slate-500">
                暂无已绑定设备
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {hostStatus.authorized_peers.map((peer) => {
                  const badge = formatTransportBadge(
                    peer.transport,
                    peer.p2p_rtt_ms
                  );
                  return (
                    <div
                      key={peer.device_id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-1 last:pb-0"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              peer.online ? "bg-emerald-400" : "bg-slate-600"
                            }`}
                          />
                          <span className="truncate text-xs font-medium text-slate-100">
                            {peer.device_name}
                          </span>
                          {peer.online && (
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[10.5px] text-slate-500">
                          ID: {peer.device_id}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {peer.online && (
                          <button
                            type="button"
                            onClick={() =>
                              void remoteLinkHostDisconnectPeer(
                                peer.device_id
                              ).then(setHostStatus)
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                          >
                            <Unplug className="h-3 w-3" />
                            <span>断开</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void remoteLinkHostRevokePeer(peer.device_id).then(
                              setHostStatus
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                          title="吊销该设备密钥并禁止重连"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>吊销</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ================== CLIENT VIEW (Mobile / Controller) ================== */
        <div className="space-y-3.5">
          {/* Active connection banner */}
          {clientStatus?.connected && (
            <div className="flex flex-col gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/12 p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
                  <span className="text-xs font-semibold text-emerald-100">
                    已联机：{clientStatus.host_name}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] ${
                      formatTransportBadge(
                        clientStatus.transport,
                        clientStatus.p2p_rtt_ms,
                        clientStatus.p2p_detail
                      ).cls
                    }`}
                  >
                    {
                      formatTransportBadge(
                        clientStatus.transport,
                        clientStatus.p2p_rtt_ms,
                        clientStatus.p2p_detail
                      ).label
                    }
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-emerald-200/80">
                  端到端加密通道已就绪，可直接远程操控电脑端 AI 工作台 / CLI。
                </div>
              </div>
              <div className="flex items-center gap-2">
                {onOpenRemoteAiWorkbench && (
                  <button
                    type="button"
                    onClick={() => {
                      onCloseModal?.();
                      onOpenRemoteAiWorkbench();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow hover:bg-sky-500"
                  >
                    <Terminal className="h-3.5 w-3.5" />
                    <span>打开远程 AI 工作台</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDisconnectClient()}
                  className="rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  断开
                </button>
              </div>
            </div>
          )}

          {/* Bind new desktop: Native QR Scanner + 6-digit code */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Link2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span className="leading-snug">绑定新电脑（一次绑定，永久一键联机）</span>
              </div>
              {canNativeScan && (
                <button
                  type="button"
                  disabled={pairBusy}
                  onClick={() => void handleScanQr()}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  <ScanLine className="h-3.5 w-3.5 shrink-0" />
                  <span>扫一扫</span>
                </button>
              )}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <KeyRound className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={pairInput}
                  onChange={(e) => setPairInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !pairBusy) {
                      void handleStartPair();
                    }
                  }}
                  placeholder="输入电脑端 6 位配对码（或粘贴 docrun://pair 链接）"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pl-8 pr-3 font-mono text-xs text-slate-100 placeholder:font-sans placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                disabled={pairBusy || !pairInput.trim()}
                onClick={() => void handleStartPair()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
              >
                {pairBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wifi className="h-3.5 w-3.5" />
                )}
                <span>{pairBusy ? "等待电脑确认…" : "立即配对"}</span>
              </button>
            </div>

            {/* Live SAS Verification Code while waiting for Desktop user to click Allow */}
            {pairProgress && pairBusy && (
              <div className="rounded-xl border border-sky-500/40 bg-sky-500/12 p-3 text-center">
                <div className="text-xs font-medium text-sky-200">
                  已向「{pairProgress.host_name}」发送绑定请求，请在电脑端核对下方安全码后点「允许绑定」
                </div>
                <div className="mt-2 inline-block rounded-lg border border-sky-400/40 bg-slate-950/80 px-4 py-1.5 font-mono text-lg font-bold tracking-[0.3em] text-sky-300">
                  {pairProgress.sas_code}
                </div>
              </div>
            )}

            {clientErr && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-200">
                {clientErr}
              </div>
            )}
            {clientNotice && (
              <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-[11.5px] text-emerald-200">
                {clientNotice}
              </div>
            )}
          </div>

          {/* Saved Hosts List — One-Tap Reconnect */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Laptop className="h-3.5 w-3.5 text-sky-400" />
                <span>
                  已绑定电脑（{clientStatus?.saved_hosts.length ?? 0}）
                </span>
              </div>
              <button
                type="button"
                disabled={refreshingOnline}
                onClick={() => void handleRefreshOnline()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                <RefreshCw
                  className={`h-3 w-3 ${refreshingOnline ? "animate-spin" : ""}`}
                />
                <span>刷新在线状态</span>
              </button>
            </div>

            {!clientStatus || clientStatus.saved_hosts.length === 0 ? (
              <div className="py-4 text-center text-[11.5px] text-slate-500">
                还没有绑定电脑。请先在电脑端 DocRun 开启「远程联机」后扫码或输入 6 位码。
              </div>
            ) : (
              <div className="space-y-2">
                {clientStatus.saved_hosts.map((host) => {
                  const isCurrentConnected =
                    clientStatus.connected &&
                    clientStatus.host_id === host.host_id;
                  const isConnectingThis =
                    clientBusyHostId === host.host_id ||
                    (clientStatus.connecting &&
                      clientStatus.host_id === host.host_id);
                  return (
                    <div
                      key={host.host_id}
                      className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800 bg-slate-900/70 p-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                              isCurrentConnected || host.online
                                ? "bg-emerald-400"
                                : "bg-slate-600"
                            }`}
                          />
                          <span className="truncate text-xs font-semibold text-slate-100">
                            {host.host_name}
                          </span>
                          {host.online === true && !isCurrentConnected && (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">
                              在线
                            </span>
                          )}
                          {host.online === false && !isCurrentConnected && (
                            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-500">
                              离线
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[10.5px] text-slate-500">
                          {host.relay_url}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {isCurrentConnected ? (
                          onOpenRemoteAiWorkbench ? (
                            <button
                              type="button"
                              onClick={() => {
                                onCloseModal?.();
                                onOpenRemoteAiWorkbench();
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
                            >
                              <Terminal className="h-3.5 w-3.5" />
                              <span>进入工作台</span>
                            </button>
                          ) : null
                        ) : (
                          <button
                            type="button"
                            disabled={isConnectingThis}
                            onClick={() => void handleConnectHost(host.host_id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-60"
                          >
                            {isConnectingThis ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Wifi className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {isConnectingThis ? "联机中…" : "一键联机"}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void remoteLinkClientRemoveHost(host.host_id).then(
                              setClientStatus
                            )
                          }
                          className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                          title="移除该主机"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Advanced Settings: Custom Relay URL & Device Name */}
      <div className="rounded-xl border border-slate-800/80 bg-slate-950/40">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between px-3.5 py-2.5 text-[11.5px] text-slate-400 hover:text-slate-200"
        >
          <span className="inline-flex items-center gap-1.5">
            <Settings2 className="h-3.5 w-3.5" />
            <span>高级设置（设备名称 / 自定义 CF 中继地址）</span>
          </span>
          <span>{showAdvanced ? "收起" : "展开"}</span>
        </button>

        {showAdvanced && (
          <div className="space-y-2.5 border-t border-slate-800/80 px-3.5 py-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                本机显示名称
              </label>
              <input
                type="text"
                value={deviceNameInput}
                onChange={(e) => setDeviceNameInput(e.target.value)}
                placeholder="例如：主力 Linux 电脑 / 小米 15"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                中继服务器地址（默认官方免费中继，支持自托管 Cloudflare Worker）
              </label>
              <input
                type="text"
                value={relayUrlInput}
                onChange={(e) => setRelayUrlInput(e.target.value)}
                placeholder="https://docrun.ink/relay"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
              <div>
                <div className="text-[11.5px] font-medium text-slate-200">
                  自动 P2P NAT 打洞直连（优先 IPv6 / UDP）
                </div>
                <div className="text-[10.5px] text-slate-500">
                  5G 秒连中继后后台自动打洞，成功后零中继流量；失败自动静默回退中继
                </div>
              </div>
              <input
                type="checkbox"
                checked={p2pEnabled}
                onChange={(e) => setP2pEnabled(e.target.checked)}
                className="h-4 w-4 accent-sky-500"
              />
            </label>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                自定义 STUN 服务器（可选，逗号分隔；留空使用内置国内/国际节点）
              </label>
              <input
                type="text"
                value={stunInput}
                onChange={(e) => setStunInput(e.target.value)}
                placeholder="stun.miwifi.com:3478, stun.cloudflare.com:3478"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={savingPrefs}
                onClick={() => void handleSaveAdvanced()}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs text-slate-100 hover:bg-slate-700"
              >
                {savingPrefs && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>保存设置</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

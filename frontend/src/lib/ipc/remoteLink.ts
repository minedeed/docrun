import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./transport";

export interface RemoteLinkPrefs {
  relay_url: string;
  lan_port: number;
  auto_start_host: boolean;
  p2p_enabled: boolean;
  stun_servers: string[];
}

export interface ActivePairingSession {
  code: string;
  qr_uri: string;
  pair_nonce: string;
  expires_at: number;
}

export interface ConnectedClientInfo {
  device_id: string;
  device_name: string;
  transport: "lan" | "relay" | "p2p" | string;
  connected_at: number;
  p2p_rtt_ms?: number | null;
}

export interface AuthorizedPeerPublic {
  device_id: string;
  device_name: string;
  paired_at: number;
  last_seen_at: number;
  online: boolean;
  transport: string;
  p2p_rtt_ms?: number | null;
}

export interface PendingPairApproval {
  request_id: string;
  device_id: string;
  device_name: string;
  sas_code: string;
  received_at: number;
}

export interface RemoteHostStatus {
  running: boolean;
  relay_connected: boolean;
  relay_url: string;
  host_id: string;
  host_name: string;
  lan_port: number;
  lan_hints: string[];
  active_pairing: ActivePairingSession | null;
  connected_clients: ConnectedClientInfo[];
  authorized_peers: AuthorizedPeerPublic[];
  pending_approvals: PendingPairApproval[];
  last_error: string | null;
}

export interface SavedRemoteHostPublic {
  host_id: string;
  host_name: string;
  relay_url: string;
  lan_hints: string[];
  paired_at: number;
  last_connected_at: number;
  online: boolean | null;
}

export interface RemoteClientStatus {
  connected: boolean;
  connecting: boolean;
  transport: "none" | "lan" | "relay" | "p2p" | string;
  host_id: string | null;
  host_name: string | null;
  host_online: boolean;
  relay_url: string;
  device_id: string;
  device_name: string;
  last_error: string | null;
  p2p_rtt_ms?: number | null;
  p2p_detail?: string | null;
  saved_hosts: SavedRemoteHostPublic[];
}

export interface PairStartResult {
  host_id: string;
  host_name: string;
  sas_code: string;
  approved: boolean;
  message: string;
}

export interface PairProgressEvent {
  stage: string;
  host_id: string;
  host_name: string;
  sas_code: string;
}

let cachedRemoteClientConnected = false;

export function setRemoteLinkClientConnectedCache(connected: boolean): void {
  cachedRemoteClientConnected = connected;
}

export function isRemoteLinkClientConnected(): boolean {
  return cachedRemoteClientConnected;
}

export async function remoteLinkGetPrefs(): Promise<RemoteLinkPrefs> {
  if (!isTauriRuntime()) {
    return {
      relay_url: "https://docrun.ink/relay",
      lan_port: 17396,
      auto_start_host: false,
      p2p_enabled: true,
      stun_servers: [],
    };
  }
  return invoke<RemoteLinkPrefs>("remote_link_get_prefs");
}

export async function remoteLinkSavePrefs(
  prefs: RemoteLinkPrefs
): Promise<RemoteLinkPrefs> {
  if (!isTauriRuntime()) return prefs;
  return invoke<RemoteLinkPrefs>("remote_link_save_prefs", { prefs });
}

export async function remoteLinkSetDeviceName(name: string): Promise<string> {
  if (!isTauriRuntime()) return name;
  return invoke<string>("remote_link_set_device_name", { name });
}

export async function remoteLinkHostStatus(): Promise<RemoteHostStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<RemoteHostStatus>("remote_link_host_status");
}

export async function remoteLinkHostStart(
  relayUrl?: string | null,
  lanPort?: number | null
): Promise<RemoteHostStatus> {
  return invoke<RemoteHostStatus>("remote_link_host_start", {
    relayUrl: relayUrl?.trim() ? relayUrl.trim() : null,
    lanPort: lanPort ?? null,
  });
}

export async function remoteLinkHostStop(): Promise<RemoteHostStatus> {
  return invoke<RemoteHostStatus>("remote_link_host_stop");
}

export async function remoteLinkHostCreatePairing(
  ttlMs?: number
): Promise<ActivePairingSession> {
  return invoke<ActivePairingSession>("remote_link_host_create_pairing", {
    ttlMs: ttlMs ?? null,
  });
}

export async function remoteLinkHostRespondApproval(
  requestId: string,
  approve: boolean
): Promise<RemoteHostStatus> {
  return invoke<RemoteHostStatus>("remote_link_host_respond_approval", {
    requestId,
    approve,
  });
}

export async function remoteLinkHostDisconnectPeer(
  deviceId: string
): Promise<RemoteHostStatus> {
  return invoke<RemoteHostStatus>("remote_link_host_disconnect_peer", {
    deviceId,
  });
}

export async function remoteLinkHostRevokePeer(
  deviceId: string
): Promise<RemoteHostStatus> {
  return invoke<RemoteHostStatus>("remote_link_host_revoke_peer", {
    deviceId,
  });
}

export async function remoteLinkClientStatus(): Promise<RemoteClientStatus | null> {
  if (!isTauriRuntime()) return null;
  const st = await invoke<RemoteClientStatus>("remote_link_client_status");
  cachedRemoteClientConnected = Boolean(st?.connected);
  return st;
}

export async function remoteLinkClientPair(
  input: string,
  relayUrl?: string | null
): Promise<PairStartResult> {
  const res = await invoke<PairStartResult>("remote_link_client_pair", {
    input,
    relayUrl: relayUrl?.trim() ? relayUrl.trim() : null,
  });
  if (res.approved) {
    const st = await remoteLinkClientStatus().catch(() => null);
    if (st) cachedRemoteClientConnected = st.connected;
  }
  return res;
}

export async function remoteLinkClientConnect(
  hostId: string
): Promise<RemoteClientStatus> {
  const st = await invoke<RemoteClientStatus>("remote_link_client_connect", {
    hostId,
  });
  cachedRemoteClientConnected = Boolean(st?.connected);
  return st;
}

export async function remoteLinkClientDisconnect(): Promise<RemoteClientStatus> {
  const st = await invoke<RemoteClientStatus>("remote_link_client_disconnect");
  cachedRemoteClientConnected = false;
  return st;
}

export async function remoteLinkClientRemoveHost(
  hostId: string
): Promise<RemoteClientStatus> {
  const st = await invoke<RemoteClientStatus>("remote_link_client_remove_host", {
    hostId,
  });
  cachedRemoteClientConnected = Boolean(st?.connected);
  return st;
}

export async function remoteLinkClientRefreshOnline(): Promise<RemoteClientStatus> {
  const st = await invoke<RemoteClientStatus>(
    "remote_link_client_refresh_online"
  );
  cachedRemoteClientConnected = Boolean(st?.connected);
  return st;
}

export async function remoteLinkClientRpc<T>(
  method: string,
  params?: Record<string, unknown>,
  timeoutSecs = 45
): Promise<T> {
  return invoke<T>("remote_link_client_rpc", {
    method,
    params: params ?? null,
    timeoutSecs,
  });
}

export async function onRemoteLinkHostStatus(
  handler: (status: RemoteHostStatus) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const unlisten = await listen<RemoteHostStatus>(
    "remote-link://host-status",
    (ev) => handler(ev.payload)
  );
  return unlisten;
}

export async function onRemoteLinkClientStatus(
  handler: (status: RemoteClientStatus) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const unlisten = await listen<RemoteClientStatus>(
    "remote-link://client-status",
    (ev) => {
      cachedRemoteClientConnected = Boolean(ev.payload?.connected);
      handler(ev.payload);
    }
  );
  return unlisten;
}

export async function onRemoteLinkPairRequest(
  handler: (req: PendingPairApproval) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const unlisten = await listen<PendingPairApproval>(
    "remote-link://pair-request",
    (ev) => handler(ev.payload)
  );
  return unlisten;
}

export async function onRemoteLinkPairProgress(
  handler: (progress: PairProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const unlisten = await listen<PairProgressEvent>(
    "remote-link://pair-progress",
    (ev) => handler(ev.payload)
  );
  return unlisten;
}

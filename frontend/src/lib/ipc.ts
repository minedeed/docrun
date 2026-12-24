import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  isEmbeddedJsLanguage,
  runEmbeddedJavaScript,
  stopEmbeddedRun,
} from "./embeddedRuntime";

export interface SandboxCapability {
  platform: string;
  backend: string;
  available: boolean;
  fs_isolation: boolean;
  net_isolation: boolean;
  note?: string | null;
}

export interface AppStatus {
  app: string;
  version: string;
  homepage: string;
  sandbox: SandboxCapability;
}

export interface RunnerInfo {
  id: string;
  display_name: string;
  aliases: string[];
  file_ext: string;
  timeout_secs: number;
  memory_mb: number;
  allow_network: boolean;
  installed: boolean;
  resolved_program?: string | null;
}

export interface RunOptions {
  stdin?: string;
  allow_network?: boolean;
  timeout_secs?: number;
  interactive_stdin?: boolean;
}

export interface CustomRunnerFile {
  id: string;
  display_name: string;
  toml_content: string;
}

export interface OrphanAssetInfo {
  rel_path: string;
  byte_size: number;
  modified_unix: number;
  in_trash_only?: boolean;
  is_image?: boolean;
}

export interface OrphanCleanResult {
  deleted_count: number;
  freed_bytes: number;
}

export type SyncConflictStrategy = "newest_wins" | "keep_conflict";

export interface WebDavConfig {
  endpoint_url: string;
  username: string;
  password: string;
  remote_root: string;
  sync_ebook_files?: boolean;
  conflict_strategy?: SyncConflictStrategy;
  auto_clean_orphans?: boolean;
  e2ee_passphrase?: string;
}

export interface WebDavTestResult {
  ok: boolean;
  status_code: number;
  message: string;
}

export interface WebDavSyncReport {
  ok: boolean;
  uploaded: number;
  downloaded: number;
  deleted_local?: number;
  deleted_remote?: number;
  orphan_detected?: number;
  orphan_cleaned?: number;
  conflicts: number;
  skipped: number;
  summary: string;
  details: string[];
}

export interface S3BackupConfig {
  endpoint_url: string;
  region: string;
  bucket: string;
  access_key_id: string;
  secret_access_key: string;
  prefix: string;
  force_path_style: boolean;
  sync_ebook_files: boolean;
  conflict_strategy?: SyncConflictStrategy;
  auto_clean_orphans?: boolean;
  e2ee_passphrase?: string;
}

export interface S3TestResult {
  ok: boolean;
  status_code: number;
  message: string;
}

export interface S3BackupReport {
  ok: boolean;
  uploaded: number;
  skipped: number;
  summary: string;
  details: string[];
}

export interface S3SyncReport {
  ok: boolean;
  uploaded: number;
  downloaded: number;
  deleted_local?: number;
  deleted_remote?: number;
  orphan_detected?: number;
  orphan_cleaned?: number;
  conflicts: number;
  skipped: number;
  summary: string;
  details: string[];
}

export interface BaiduPanBuiltinDefaults {
  has_builtin_app: boolean;
  has_builtin_secret: boolean;
  app_key: string;
  app_name: string;
  default_remote_root: string;
}

export interface BaiduPanConfig {
  oauth_relay_url?: string;
  app_key: string;
  secret_key: string;
  access_token: string;
  refresh_token: string;
  expires_at_unix: number;
  remote_root: string;
  sync_ebook_files: boolean;
  conflict_strategy?: SyncConflictStrategy;
  auto_clean_orphans?: boolean;
  e2ee_passphrase?: string;
}

export interface BaiduDeviceCodeResult {
  device_code: string;
  user_code: string;
  verification_url: string;
  qrcode_url: string;
  qr_content: string;
  expires_in: number;
  interval: number;
}

export interface BaiduDeviceTokenPollResult {
  status: "pending" | "authorized" | "expired" | "denied" | "error";
  token?: BaiduPanTokenResult | null;
  user?: BaiduPanUserInfo | null;
  message: string;
}

export interface BaiduOAuthSuccessEvent {
  mode: "relay" | "code" | "implicit";
  token: BaiduPanTokenResult;
  user?: BaiduPanUserInfo | null;
  app_name?: string | null;
  oauth_relay_url?: string | null;
}

export interface BaiduPanTokenResult {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at_unix: number;
  scope: string;
}

export interface BaiduPanUserInfo {
  ok: boolean;
  baidu_name: string;
  netdisk_name: string;
  vip_type: number;
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
  message: string;
  refreshed_token?: BaiduPanTokenResult | null;
}

export interface BaiduPanSyncReport {
  ok: boolean;
  uploaded: number;
  downloaded: number;
  deleted_local?: number;
  deleted_remote?: number;
  orphan_detected?: number;
  orphan_cleaned?: number;
  conflicts: number;
  skipped: number;
  summary: string;
  details: string[];
  refreshed_token?: BaiduPanTokenResult | null;
}

export type RunEvent =
  | { type: "stage"; name: string }
  | { type: "stdout"; chunk: string }
  | { type: "stderr"; chunk: string }
  | { type: "truncated" }
  | {
      type: "finished";
      exit_code: number | null;
      elapsed_ms: number;
      timed_out: boolean;
      cancelled: boolean;
    };

export interface NoteEntry {
  rel_path: string;
  title: string;
  is_dir: boolean;
  children: NoteEntry[];
}

export interface VaultSnapshot {
  root: string;
  name: string;
  entries: NoteEntry[];
}

export interface SearchHit {
  rel_path: string;
  title: string;
  snippet: string;
  match_in_title: boolean;
}

export interface TagSummary {
  tag: string;
  count: number;
  notes: string[];
}

export interface BacklinkItem {
  source_rel_path: string;
  source_title: string;
  snippet: string;
}

export interface GraphNode {
  id: string;
  label: string;
  kind: "note" | "tag";
  rel_path?: string | null;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: "wikilink" | "tag";
}

export interface VaultGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface CompanionStatus {
  running: boolean;
  port: number;
  lan_url?: string | null;
  local_url?: string | null;
  token?: string | null;
  web_url?: string | null;
  web_available?: boolean;
}

export interface CompanionClientConfig {
  url: string;
  token: string;
}

const COMPANION_STORAGE_KEY = "docrun_companion_client_v1";

/** Detect whether the UI is running on a mobile OS (Android / iOS native WebView or mobile browser). */
let detectedBackendPlatform: string | null = null;

export function isMobilePlatform(platformHint?: string | null): boolean {
  const hint = (platformHint ?? detectedBackendPlatform)?.toLowerCase();
  if (hint === "android" || hint === "ios") return true;
  if (hint === "linux" || hint === "macos" || hint === "windows") {
    if (isTauriRuntime()) return false;
  }
  if (typeof navigator === "undefined") return false;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) {
    return true;
  }
  if (typeof window !== "undefined") {
    const coarsePointer =
      window.matchMedia?.("(pointer: coarse)").matches ?? false;
    const noHover = window.matchMedia?.("(hover: none)").matches ?? false;
    if (coarsePointer && (noHover || navigator.maxTouchPoints > 0)) {
      return true;
    }
  }
  return false;
}

/** Auto-pair when a phone opens the LAN Companion QR link `http://<LAN>:<PORT>/?token=<TOKEN>`. */
function captureUrlPairingToken(): CompanionClientConfig | null {
  if (typeof window === "undefined" || isTauriRuntime()) return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token")?.trim();
    if (!token) return null;
    const cfg: CompanionClientConfig = {
      url: window.location.origin,
      token,
    };
    setCompanionClientConfig(cfg);
    params.delete("token");
    const nextSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", cleanUrl);
    return cfg;
  } catch {
    return null;
  }
}

export function getCompanionClientConfig(): CompanionClientConfig | null {
  const fromUrl = captureUrlPairingToken();
  if (fromUrl) return fromUrl;
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(COMPANION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CompanionClientConfig;
    if (parsed.url && parsed.token) return parsed;
    return null;
  } catch {
    return null;
  }
}

async function companionApiFetch<T>(
  path: string,
  payload?: unknown
): Promise<T | null> {
  const cfg = getCompanionClientConfig();
  if (!cfg) return null;
  const base = cfg.url.replace(/\/+$/, "");
  const resp = await fetch(`${base}${path}`, {
    method: payload === undefined ? "GET" : "POST",
    headers: {
      "X-DocRun-Token": cfg.token,
      ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try {
      const errJson = (await resp.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await resp.json()) as T;
}

export function setCompanionClientConfig(
  cfg: CompanionClientConfig | null
): void {
  if (typeof localStorage === "undefined") return;
  if (!cfg) {
    localStorage.removeItem(COMPANION_STORAGE_KEY);
  } else {
    localStorage.setItem(COMPANION_STORAGE_KEY, JSON.stringify(cfg));
  }
}

export async function companionGetStatus(): Promise<CompanionStatus> {
  if (!isTauriRuntime()) {
    return { running: false, port: 17395 };
  }
  return invoke<CompanionStatus>("companion_status");
}

export async function companionStart(port?: number): Promise<CompanionStatus> {
  return invoke<CompanionStatus>("companion_start", { port: port ?? null });
}

export async function companionStop(): Promise<CompanionStatus> {
  return invoke<CompanionStatus>("companion_stop");
}

export async function companionTestConnection(
  url: string,
  token: string
): Promise<AppStatus> {
  const cleanUrl = url.replace(/\/+$/, "");
  const resp = await fetch(`${cleanUrl}/api/ping`, {
    headers: { "X-DocRun-Token": token },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
  }
  return (await resp.json()) as AppStatus;
}

export interface FetchedPage {
  final_url: string;
  html: string;
  content_type?: string | null;
  status_code?: number;
  frame_blocked?: boolean;
}

export interface WebviewFetchResult {
  status: "extracted" | "needs_verification";
  final_url: string;
  html: string;
  reason?: string | null;
}

export interface BackupSnapshot {
  id: string;
  label: string;
  created_at_unix: number;
  file_count: number;
  total_bytes: number;
}

export interface TrashItem {
  id: string;
  original_rel_path: string;
  title: string;
  is_dir: boolean;
  deleted_at_unix: number;
  size_bytes: number;
}

export interface NoteRevision {
  id: string;
  saved_at_unix: number;
  char_count: number;
  preview: string;
}

export interface GitVaultStatus {
  git_available: boolean;
  is_repo: boolean;
  branch: string | null;
  remote_url: string | null;
  changed_files: string[];
  ahead: number;
  behind: number;
}

export interface GitSyncResult {
  ok: boolean;
  summary: string;
  stdout: string;
  stderr: string;
}

export interface FileReplaceMatch {
  rel_path: string;
  title: string;
  match_count: number;
  samples: string[];
}

export interface VaultReplaceReport {
  total_matches: number;
  files_affected: number;
  applied: boolean;
  files: FileReplaceMatch[];
}

export interface SavedArticle {
  id: string;
  source_url: string;
  title: string;
  byline?: string | null;
  site_name?: string | null;
  saved_at_unix: number;
  html_rel_path: string;
}

export interface HighlightAnnotation {
  id: string;
  article_id: string;
  exact_quote: string;
  prefix: string;
  suffix: string;
  color: string;
  note?: string | null;
  created_at_unix: number;
}

export interface LoadedArticle {
  meta: SavedArticle;
  html: string;
  highlights: HighlightAnnotation[];
}

interface CachedImagePayload {
  mime: string;
  bytes: number[];
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// --- Browser Preview In-Memory Fallback Vault ---
const MOCK_NOTES: Record<string, string> = {
  "Welcome.md": `# 欢迎使用 DocRun

DocRun 是一款 **本地优先** 的标准 Markdown 笔记与编程学习软件（\`docrun.ink\`）。

- 磁盘上保存 **100% 标准 GFM \`.md\` 文件**，不绑架用户数据。
- 点击右上角「渲染 / 源码」随时双向无损切换，输入 \`/\` 唤起快捷块菜单。
- 文档里的每一个代码块都可以按 \`Ctrl+Enter\` 直接在**本地隔离沙箱**中运行。

## Python 示例

\`\`\`python
for i in range(1, 4):
    print(f"Hello DocRun #{i}")
\`\`\`

## 学习任务清单

- [x] 本地沙箱引擎
- [x] 标准 Markdown 双模编辑器
- [x] 沉浸阅读空间、电子书架与 RSS 订阅联动
- [x] 全文检索、双链反链与 KaTeX / Mermaid

参考：[[Rust-入门练习]] · 数学公式 $E = mc^2$

$$
\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}
$$

\`\`\`mermaid
flowchart LR
    Read["阅读教程"] --> Run["沙箱试跑"]
    Run --> Note["双链笔记"]
\`\`\`

#DocRun #入门指南
`,
  "Rust-入门练习.md": `# Rust 入门练习

\`\`\`rust
fn main() {
    let sum: i32 = (1..=5).sum();
    println!("sum = {sum}");
}
\`\`\`

| 特性 | 说明 |
| --- | --- |
| 文件隔离 | 只读宿主机，仅临时工作区可写 |
| 网络隔离 | 默认断网，可按块放开 |
`,
};

function buildMockSnapshot(): VaultSnapshot {
  return {
    root: "/mock/DocRunVault",
    name: "DocRunVault (预览)",
    entries: Object.keys(MOCK_NOTES)
      .sort()
      .map((rel) => ({
        rel_path: rel,
        title: rel.replace(/\.md$/i, ""),
        is_dir: false,
        children: [],
      })),
  };
}

export async function fetchAppStatus(): Promise<AppStatus> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        return await companionTestConnection(companion.url, companion.token);
      } catch {
        // Fall back to embedded worker mode if companion unreachable
      }
    }
    return {
      app: "DocRun (Web / Mobile)",
      version: "0.1.0",
      homepage: "https://docrun.ink",
      sandbox: {
        platform: "web-worker",
        backend: "embedded-js-worker",
        available: true,
        fs_isolation: true,
        net_isolation: true,
        note: "内置离线 Web Worker 可直接运行 JavaScript；连接「局域网桌面伴侣」后可远程运行 Python/C/C++/Rust/Go。",
      },
    };
  }
  const status = await invoke<AppStatus>("ping");
  detectedBackendPlatform = status.sandbox?.platform ?? null;
  return status;
}

export async function fetchRunners(): Promise<RunnerInfo[]> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        const resp = await fetch(
          `${companion.url.replace(/\/+$/, "")}/api/runners`,
          { headers: { "X-DocRun-Token": companion.token } }
        );
        if (resp.ok) {
          return (await resp.json()) as RunnerInfo[];
        }
      } catch {
        // Fall through to embedded JS runner defaults
      }
    }
    return [
      { id: "javascript", display_name: "JavaScript (内置 Worker)", aliases: ["js", "node", "mjs"], file_ext: "mjs", timeout_secs: 8, memory_mb: 128, allow_network: false, installed: true },
      { id: "python", display_name: "Python", aliases: ["py"], file_ext: "py", timeout_secs: 10, memory_mb: 256, allow_network: false, installed: false },
      { id: "c", display_name: "C (GCC)", aliases: ["gcc"], file_ext: "c", timeout_secs: 10, memory_mb: 256, allow_network: false, installed: false },
      { id: "cpp", display_name: "C++ (G++)", aliases: ["c++"], file_ext: "cpp", timeout_secs: 10, memory_mb: 256, allow_network: false, installed: false },
      { id: "rust", display_name: "Rust (rustc)", aliases: ["rs"], file_ext: "rs", timeout_secs: 15, memory_mb: 512, allow_network: false, installed: false },
      { id: "go", display_name: "Go", aliases: ["golang"], file_ext: "go", timeout_secs: 15, memory_mb: 512, allow_network: false, installed: false },
      { id: "bash", display_name: "Bash / Shell", aliases: ["sh"], file_ext: "sh", timeout_secs: 10, memory_mb: 128, allow_network: false, installed: false },
    ];
  }
  return invoke<RunnerInfo[]>("list_runners");
}

export async function openDefaultVault(): Promise<VaultSnapshot> {
  if (!isTauriRuntime()) {
    try {
      const remote = await companionApiFetch<VaultSnapshot>("/api/vault/open");
      if (remote) return remote;
    } catch {
      // fall back to offline demo vault
    }
    return buildMockSnapshot();
  }
  return invoke<VaultSnapshot>("vault_open_default");
}

export async function pickAndOpenVault(): Promise<VaultSnapshot | null> {
  if (!isTauriRuntime()) {
    try {
      const remote = await companionApiFetch<VaultSnapshot>("/api/vault/open");
      if (remote) return remote;
    } catch {
      // ignore
    }
    return buildMockSnapshot();
  }
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "选择本地笔记库文件夹",
  });
  if (!selected || Array.isArray(selected)) return null;
  return invoke<VaultSnapshot>("vault_open", { path: selected });
}

export async function refreshVault(): Promise<VaultSnapshot> {
  if (!isTauriRuntime()) {
    try {
      const remote = await companionApiFetch<VaultSnapshot>("/api/vault/open");
      if (remote) return remote;
    } catch {
      // ignore
    }
    return buildMockSnapshot();
  }
  return invoke<VaultSnapshot>("vault_refresh");
}

export async function readVaultNote(relPath: string): Promise<string> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ content: string }>("/api/vault/read", {
        rel_path: relPath,
      });
      if (res) return res.content;
    }
    return MOCK_NOTES[relPath] ?? "";
  }
  return invoke<string>("vault_read_note", { relPath });
}

export async function writeVaultNote(
  relPath: string,
  content: string
): Promise<void> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      await companionApiFetch("/api/vault/write", {
        rel_path: relPath,
        content,
      });
      return;
    }
    MOCK_NOTES[relPath] = content;
    return;
  }
  await invoke("vault_write_note", { relPath, content });
}

export async function flushVaultSaves(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("vault_flush_saves");
}

export async function createVaultNote(
  relPath: string,
  initialContent?: string
): Promise<NoteEntry> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<NoteEntry>("/api/vault/create", {
        rel_path: relPath,
        content: initialContent ?? null,
      });
      if (res) return res;
    }
    const normalized = relPath.endsWith(".md") ? relPath : `${relPath}.md`;
    const title = normalized.replace(/\.md$/i, "");
    MOCK_NOTES[normalized] = initialContent ?? `# ${title}\n\n`;
    return { rel_path: normalized, title, is_dir: false, children: [] };
  }
  return invoke<NoteEntry>("vault_create_note", { relPath, initialContent });
}

export async function renameVaultNote(
  oldRelPath: string,
  newRelPath: string
): Promise<string> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ rel_path: string }>("/api/vault/rename", {
        old_rel_path: oldRelPath,
        new_rel_path: newRelPath,
      });
      if (res) return res.rel_path;
    }
    const next = newRelPath.endsWith(".md") ? newRelPath : `${newRelPath}.md`;
    MOCK_NOTES[next] = MOCK_NOTES[oldRelPath] ?? "";
    delete MOCK_NOTES[oldRelPath];
    return next;
  }
  return invoke<string>("vault_rename_note", { oldRelPath, newRelPath });
}

export async function deleteVaultNote(relPath: string): Promise<void> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      await companionApiFetch("/api/vault/delete", { rel_path: relPath });
      return;
    }
    delete MOCK_NOTES[relPath];
    return;
  }
  await invoke("vault_delete_note", { relPath });
}

export async function vaultSearch(
  query: string,
  limit = 20
): Promise<SearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const remote = await companionApiFetch<SearchHit[]>("/api/vault/search", {
        query: q,
        limit,
      });
      if (remote) return remote;
    }
    const qLower = q.toLowerCase();
    return Object.entries(MOCK_NOTES)
      .filter(
        ([rel, content]) =>
          rel.toLowerCase().includes(qLower) ||
          content.toLowerCase().includes(qLower)
      )
      .slice(0, limit)
      .map(([rel, content]) => {
        const title = rel.replace(/\.md$/i, "");
        const matchLine =
          content
            .split(/\r?\n/)
            .find((l) => l.toLowerCase().includes(qLower))
            ?.trim() ?? "";
        return {
          rel_path: rel,
          title,
          snippet: matchLine.slice(0, 140),
          match_in_title: title.toLowerCase().includes(qLower),
        };
      });
  }
  return invoke<SearchHit[]>("vault_search", { query: q, limit });
}

export async function vaultListTags(): Promise<TagSummary[]> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      try {
        const remote = await companionApiFetch<TagSummary[]>("/api/vault/tags");
        if (remote) return remote;
      } catch {
        // fallback
      }
    }
    const map = new Map<string, Set<string>>();
    for (const [rel, content] of Object.entries(MOCK_NOTES)) {
      const stripped = content.replace(/```[\s\S]*?```/g, "");
      const matches = stripped.matchAll(/(?:^|[\s(:：，、])#([a-zA-Z\u4e00-\u9fa5][\w\u4e00-\u9fa5/-]*)/g);
      for (const m of matches) {
        const tag = m[1].toLowerCase();
        if (!map.has(tag)) map.set(tag, new Set());
        map.get(tag)!.add(rel);
      }
    }
    return Array.from(map.entries())
      .map(([tag, set]) => ({
        tag,
        count: set.size,
        notes: Array.from(set).sort(),
      }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }
  return invoke<TagSummary[]>("vault_list_tags");
}

export async function vaultGetBacklinks(
  relPath: string
): Promise<BacklinkItem[]> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      try {
        const remote = await companionApiFetch<BacklinkItem[]>("/api/vault/backlinks", {
          rel_path: relPath,
        });
        if (remote) return remote;
      } catch {
        // fallback
      }
    }
    const stem = relPath.replace(/\.md$/i, "").split("/").pop()?.toLowerCase() ?? "";
    const fullNorm = relPath.replace(/\.md$/i, "").toLowerCase();
    const out: BacklinkItem[] = [];
    for (const [src, content] of Object.entries(MOCK_NOTES)) {
      if (src === relPath) continue;
      for (const line of content.split(/\r?\n/)) {
        const matches = line.matchAll(/\[\[([^\]]+)\]\]/g);
        for (const m of matches) {
          const target = m[1].split("|")[0].split("#")[0].replace(/\.md$/i, "").trim().toLowerCase();
          if (target === stem || target === fullNorm) {
            out.push({
              source_rel_path: src,
              source_title: src.replace(/\.md$/i, ""),
              snippet: line.trim().slice(0, 140),
            });
          }
        }
      }
    }
    return out;
  }
  return invoke<BacklinkItem[]>("vault_get_backlinks", { relPath });
}

export async function vaultResolveWikilink(
  target: string
): Promise<string | null> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ rel_path: string | null }>(
        "/api/vault/resolve",
        { target }
      );
      if (res) return res.rel_path;
    }
    const norm = target.split("|")[0].split("#")[0].replace(/\.md$/i, "").trim().toLowerCase();
    for (const rel of Object.keys(MOCK_NOTES)) {
      const fullNorm = rel.replace(/\.md$/i, "").toLowerCase();
      const stem = fullNorm.split("/").pop() ?? fullNorm;
      if (fullNorm === norm || stem === norm) return rel;
    }
    return null;
  }
  return invoke<string | null>("vault_resolve_wikilink", { target });
}

export async function vaultCreateFolder(relPath: string): Promise<string> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ rel_path: string }>("/api/vault/folder", {
        rel_path: relPath,
      });
      if (res) return res.rel_path;
    }
    return relPath;
  }
  return invoke<string>("vault_create_folder", { relPath });
}

export async function vaultRenameFolder(
  oldRelPath: string,
  newRelPath: string
): Promise<string> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ rel_path: string }>(
        "/api/vault/folder-rename",
        { old_rel_path: oldRelPath, new_rel_path: newRelPath }
      );
      if (res) return res.rel_path;
    }
    return newRelPath;
  }
  return invoke<string>("vault_rename_folder", { oldRelPath, newRelPath });
}

export async function vaultDeleteFolder(relPath: string): Promise<number> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ trashed: number }>(
        "/api/vault/folder-delete",
        { rel_path: relPath }
      );
      if (res) return res.trashed;
    }
    return 0;
  }
  return invoke<number>("vault_delete_folder", { relPath });
}

export async function vaultGetGraph(): Promise<VaultGraph> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      try {
        const remote = await companionApiFetch<VaultGraph>("/api/vault/graph");
        if (remote) return remote;
      } catch {
        // fallback
      }
    }
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const rels = Object.keys(MOCK_NOTES);
    const stemMap = new Map<string, string>();
    for (const rel of rels) {
      const title = rel.replace(/\.md$/i, "");
      const id = `note:${rel}`;
      stemMap.set(title.toLowerCase(), id);
      nodes.push({ id, label: title, kind: "note", rel_path: rel });
    }
    const tagSeen = new Set<string>();
    for (const [rel, content] of Object.entries(MOCK_NOTES)) {
      const srcId = `note:${rel}`;
      for (const m of content.matchAll(/\[\[([^\]]+)\]\]/g)) {
        const target = m[1].split("|")[0].split("#")[0].replace(/\.md$/i, "").trim().toLowerCase();
        const tid = stemMap.get(target);
        if (tid && tid !== srcId) {
          edges.push({ source: srcId, target: tid, kind: "wikilink" });
        }
      }
      const stripped = content.replace(/```[\s\S]*?```/g, "");
      for (const m of stripped.matchAll(/(?:^|[\s(:：，、])#([a-zA-Z\u4e00-\u9fa5][\w\u4e00-\u9fa5/-]*)/g)) {
        const tag = m[1].toLowerCase();
        const tagId = `tag:${tag}`;
        if (!tagSeen.has(tagId)) {
          tagSeen.add(tagId);
          nodes.push({ id: tagId, label: `#${tag}`, kind: "tag", rel_path: null });
        }
        edges.push({ source: srcId, target: tagId, kind: "tag" });
      }
    }
    return { nodes, edges };
  }
  return invoke<VaultGraph>("vault_get_graph");
}

export async function listenVaultChanged(
  onChanged: () => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen("vault-changed", () => {
    onChanged();
  });
}

export async function exportSaveFile(params: {
  defaultFilename: string;
  filterName: string;
  extensions: string[];
  content: string;
  mimeType: string;
}): Promise<string | null> {
  if (!isTauriRuntime()) {
    const blob = new Blob([params.content], { type: params.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = params.defaultFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return params.defaultFilename;
  }
  const dest = await saveDialog({
    defaultPath: params.defaultFilename,
    filters: [{ name: params.filterName, extensions: params.extensions }],
  });
  if (!dest) return null;
  await invoke("export_write_file", { path: dest, content: params.content });
  return dest;
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  const androidBridge = getAndroidNativeBridge();
  if (androidBridge?.openExternalUrl) {
    androidBridge.openExternalUrl(trimmed);
    return;
  }
  if (!isTauriRuntime()) {
    window.open(trimmed, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_external_url", { url: trimmed });
}

export async function saveVaultImage(
  bytes: Uint8Array,
  ext: string
): Promise<string> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ rel_path: string }>(
        "/api/vault/save-image",
        { bytes_base64: uint8ToBase64(bytes), ext }
      );
      if (res) return res.rel_path;
    }
    return `assets/preview-${Date.now()}.${ext}`;
  }
  return invoke<string>("vault_save_image", {
    bytes: Array.from(bytes),
    ext,
  });
}

export async function loadVaultAssetBlobUrl(
  relPath: string
): Promise<string | null> {
  const ext = relPath.split(".").pop()?.toLowerCase() ?? "png";
  const mime =
    ext === "jpg" || ext === "jpeg"
      ? "image/jpeg"
      : ext === "gif"
        ? "image/gif"
        : ext === "webp"
          ? "image/webp"
          : ext === "avif"
            ? "image/avif"
            : ext === "svg"
              ? "image/svg+xml"
              : "image/png";

  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (!companion) return null;
    try {
      const resp = await fetch(
        `${companion.url.replace(/\/+$/, "")}/api/vault/read-asset`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-DocRun-Token": companion.token,
          },
          body: JSON.stringify({ rel_path: relPath }),
        }
      );
      if (!resp.ok) return null;
      const raw = await resp.arrayBuffer();
      return URL.createObjectURL(new Blob([raw], { type: mime }));
    } catch {
      return null;
    }
  }
  try {
    const raw = await invoke<ArrayBuffer>("vault_read_asset_bytes", { relPath });
    const blob = new Blob([raw], { type: mime });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

async function runViaLanCompanion(
  companion: CompanionClientConfig,
  params: {
    runId: string;
    language: string;
    code: string;
    options?: RunOptions;
    onEvent: (event: RunEvent) => void;
  }
): Promise<void> {
  const resp = await fetch(`${companion.url.replace(/\/+$/, "")}/api/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-DocRun-Token": companion.token,
    },
    body: JSON.stringify({
      run_id: params.runId,
      language: params.language,
      code: params.code,
      options: params.options ?? {},
    }),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`桌面伴侣返回 HTTP ${resp.status}`);
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIdx = buffer.indexOf("\n");
    while (newlineIdx >= 0) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (line) {
        try {
          params.onEvent(JSON.parse(line) as RunEvent);
        } catch {
          // ignore malformed line
        }
      }
      newlineIdx = buffer.indexOf("\n");
    }
  }
}

export async function runCodeSnippet(params: {
  runId: string;
  language: string;
  code: string;
  options?: RunOptions;
  onEvent: (event: RunEvent) => void;
}): Promise<void> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      await runViaLanCompanion(companion, params);
      return;
    }
    if (isEmbeddedJsLanguage(params.language)) {
      await runEmbeddedJavaScript({
        runId: params.runId,
        code: params.code,
        stdin: params.options?.stdin,
        allowNetwork: params.options?.allow_network,
        timeoutMs: (params.options?.timeout_secs ?? 8) * 1000,
        onEvent: params.onEvent,
      });
      return;
    }
    params.onEvent({ type: "stage", name: "running" });
    params.onEvent({
      type: "stderr",
      chunk: `当前环境无原生 ${params.language} 沙箱。请点击顶部「跨端伴侣」配对你的桌面端 DocRun，或改用 JavaScript（内置离线 Worker 免配置可跑）。\n`,
    });
    params.onEvent({
      type: "finished",
      exit_code: 1,
      elapsed_ms: 1,
      timed_out: false,
      cancelled: false,
    });
    return;
  }

  const channel = new Channel<RunEvent>();
  channel.onmessage = params.onEvent;

  await invoke("run_code", {
    runId: params.runId,
    language: params.language,
    code: params.code,
    options: params.options ?? {},
    onEvent: channel,
  });
}

export async function stopCodeRun(runId: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    if (stopEmbeddedRun(runId)) return true;
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        const resp = await fetch(
          `${companion.url.replace(/\/+$/, "")}/api/stop`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-DocRun-Token": companion.token,
            },
            body: JSON.stringify({ run_id: runId }),
          }
        );
        if (resp.ok) {
          const data = (await resp.json()) as { stopped?: boolean };
          return Boolean(data.stopped);
        }
      } catch {
        return false;
      }
    }
    return false;
  }
  return invoke<boolean>("stop_run", { runId });
}

export async function sendCodeStdin(
  runId: string,
  input: string
): Promise<boolean> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        const res = await companionApiFetch<{ sent?: boolean }>("/api/run/stdin", {
          run_id: runId,
          input,
          close: false,
        });
        return Boolean(res?.sent);
      } catch {
        return false;
      }
    }
    return false;
  }
  return invoke<boolean>("send_run_stdin", { runId, input });
}

export async function closeCodeStdin(runId: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        const res = await companionApiFetch<{ closed?: boolean }>(
          "/api/run/stdin",
          { run_id: runId, input: "", close: true }
        );
        return Boolean(res?.closed);
      } catch {
        return false;
      }
    }
    return false;
  }
  return invoke<boolean>("close_run_stdin", { runId });
}

export async function listCustomRunners(): Promise<CustomRunnerFile[]> {
  if (!isTauriRuntime()) return [];
  return invoke<CustomRunnerFile[]>("list_custom_runners");
}

export async function saveCustomRunner(
  tomlContent: string
): Promise<CustomRunnerFile> {
  if (!isTauriRuntime()) {
    throw new Error("自定义 Runner 配置管理仅在桌面端/原生端可用");
  }
  return invoke<CustomRunnerFile>("save_custom_runner", { tomlContent });
}

export async function deleteCustomRunner(id: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("delete_custom_runner", { id });
}

export async function vaultFindOrphanAssets(): Promise<OrphanAssetInfo[]> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<OrphanAssetInfo[]>(
        "/api/vault/orphan-assets"
      );
      if (res) return res;
    }
    return [];
  }
  return invoke<OrphanAssetInfo[]>("vault_find_orphan_assets");
}

export async function vaultCleanOrphanAssets(
  relPaths: string[]
): Promise<OrphanCleanResult> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<OrphanCleanResult>(
        "/api/vault/orphan-assets/clean",
        { rel_paths: relPaths }
      );
      if (res) return res;
    }
    return { deleted_count: 0, freed_bytes: 0 };
  }
  return invoke<OrphanCleanResult>("vault_clean_orphan_assets", { relPaths });
}

export async function vaultWebdavTest(
  config: WebDavConfig
): Promise<WebDavTestResult> {
  if (!isTauriRuntime()) {
    throw new Error("WebDAV 同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<WebDavTestResult>("vault_webdav_test", { config });
}

export async function vaultWebdavSync(
  config: WebDavConfig
): Promise<WebDavSyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("WebDAV 同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<WebDavSyncReport>("vault_webdav_sync", { config });
}

export async function vaultWebdavBackup(
  config: WebDavConfig,
  backupRoot: string,
  timestampedSubfolder = false
): Promise<WebDavSyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("WebDAV 云备份仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<WebDavSyncReport>("vault_webdav_backup", {
    config,
    backupRoot,
    timestampedSubfolder,
  });
}

export async function vaultS3Test(
  config: S3BackupConfig
): Promise<S3TestResult> {
  if (!isTauriRuntime()) {
    throw new Error("S3 对象存储备份仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<S3TestResult>("vault_s3_test", { config });
}

export async function vaultS3Sync(
  config: S3BackupConfig,
  syncPrefix = "DocRunVault"
): Promise<S3SyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("S3 对象存储同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<S3SyncReport>("vault_s3_sync", {
    config,
    syncPrefix,
  });
}

export async function vaultS3Backup(
  config: S3BackupConfig,
  timestampedSubfolder = false
): Promise<S3BackupReport> {
  if (!isTauriRuntime()) {
    throw new Error("S3 对象存储备份仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<S3BackupReport>("vault_s3_backup", {
    config,
    timestampedSubfolder,
  });
}

export async function vaultBaiduBuiltinDefaults(): Promise<BaiduPanBuiltinDefaults> {
  if (!isTauriRuntime()) {
    return {
      has_builtin_app: false,
      has_builtin_secret: false,
      app_key: "",
      app_name: "",
      default_remote_root: "/apps/DocRun/Vault",
    };
  }
  return invoke<BaiduPanBuiltinDefaults>("vault_baidu_builtin_defaults");
}

export async function vaultBaiduAuthUrl(
  appKey: string,
  useImplicit = false
): Promise<string> {
  if (!isTauriRuntime()) {
    const key = appKey.trim();
    if (!key) throw new Error("请先填写 AppKey");
    if (useImplicit) {
      return `https://openapi.baidu.com/oauth/2.0/authorize?response_type=token&client_id=${encodeURIComponent(key)}&redirect_uri=oob&scope=basic,netdisk&display=popup`;
    }
    return `https://openapi.baidu.com/oauth/2.0/authorize?response_type=code&client_id=${encodeURIComponent(key)}&redirect_uri=oob&scope=basic,netdisk&display=popup&qrcode=1`;
  }
  return invoke<string>("vault_baidu_auth_url", { appKey, useImplicit });
}

export async function vaultBaiduDeviceCode(
  appKey: string
): Promise<BaiduDeviceCodeResult> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘设备码授权仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduDeviceCodeResult>("vault_baidu_device_code", { appKey });
}

export async function vaultBaiduDeviceToken(params: {
  appKey: string;
  secretKey: string;
  deviceCode: string;
}): Promise<BaiduDeviceTokenPollResult> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘设备码轮询仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduDeviceTokenPollResult>("vault_baidu_device_token", {
    appKey: params.appKey,
    secretKey: params.secretKey,
    deviceCode: params.deviceCode,
  });
}

export async function vaultBaiduRelayLogin(
  relayUrl?: string
): Promise<{ platform: "desktop" | "android"; startUrl: string }> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘登录与同步仅在原生客户端（桌面端/安卓端）可用");
  }
  const startUrl = await invoke<string>("vault_baidu_relay_login", {
    relayUrl: relayUrl?.trim() || null,
  });
  const androidBridge = getAndroidNativeBridge();
  if (androidBridge?.baiduOpenOAuth) {
    androidBridge.baiduOpenOAuth(startUrl);
    return { platform: "android", startUrl };
  }
  return { platform: "desktop", startUrl };
}

export async function vaultBaiduOAuthWindowLogin(params: {
  appKey: string;
  secretKey: string;
}): Promise<{ platform: "desktop" | "android"; mode: "code" | "implicit" }> {
  const androidBridge = getAndroidNativeBridge();
  const useImplicit = !params.secretKey.trim();
  if (androidBridge?.baiduOpenOAuth) {
    const authUrl = await vaultBaiduAuthUrl(params.appKey, useImplicit);
    androidBridge.baiduOpenOAuth(authUrl);
    return { platform: "android", mode: useImplicit ? "implicit" : "code" };
  }
  if (!isTauriRuntime()) {
    throw new Error("百度网盘窗口授权仅在原生客户端（桌面端/安卓端）可用");
  }
  const mode = await invoke<string>("vault_baidu_oauth_window_login", {
    appKey: params.appKey,
    secretKey: params.secretKey,
  });
  return {
    platform: "desktop",
    mode: mode === "implicit" ? "implicit" : "code",
  };
}

export async function vaultBaiduCompleteOAuthCallback(params: {
  callbackUrl: string;
  appKey: string;
  secretKey: string;
  relayUrl?: string;
}): Promise<BaiduOAuthSuccessEvent> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘授权仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduOAuthSuccessEvent>("vault_baidu_complete_oauth_callback", {
    callbackUrl: params.callbackUrl,
    appKey: params.appKey,
    secretKey: params.secretKey,
    relayUrl: params.relayUrl?.trim() || null,
  });
}

export function onBaiduOAuthResult(handlers: {
  onSuccess: (event: BaiduOAuthSuccessEvent) => void;
  onAndroidCallbackUrl?: (url: string) => void;
  onError?: (err: string) => void;
}): () => void {
  getAndroidNativeBridge();
  const androidListener = (payload: { url: string }) => {
    if (payload?.url && handlers.onAndroidCallbackUrl) {
      handlers.onAndroidCallbackUrl(payload.url);
    }
  };
  androidBaiduOAuthListeners.add(androidListener);

  let unlistenSuccess: (() => void) | null = null;
  let unlistenError: (() => void) | null = null;
  let disposed = false;

  if (isTauriRuntime()) {
    void listen<BaiduOAuthSuccessEvent>("baidu-pan://oauth-success", (ev) => {
      if (!disposed && ev.payload?.token?.access_token) {
        handlers.onSuccess(ev.payload);
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenSuccess = unlisten;
    });

    void listen<string>("baidu-pan://oauth-error", (ev) => {
      if (!disposed && ev.payload && handlers.onError) {
        handlers.onError(ev.payload);
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenError = unlisten;
    });
  }

  return () => {
    disposed = true;
    androidBaiduOAuthListeners.delete(androidListener);
    if (unlistenSuccess) {
      unlistenSuccess();
      unlistenSuccess = null;
    }
    if (unlistenError) {
      unlistenError();
      unlistenError = null;
    }
  };
}

export async function vaultBaiduExchangeCode(params: {
  appKey: string;
  secretKey: string;
  code: string;
}): Promise<BaiduPanTokenResult> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘授权仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanTokenResult>("vault_baidu_exchange_code", {
    appKey: params.appKey,
    secretKey: params.secretKey,
    code: params.code,
  });
}

export async function vaultBaiduRefreshToken(params: {
  appKey: string;
  secretKey: string;
  refreshToken: string;
}): Promise<BaiduPanTokenResult> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanTokenResult>("vault_baidu_refresh_token", {
    appKey: params.appKey,
    secretKey: params.secretKey,
    refreshToken: params.refreshToken,
  });
}

export async function vaultBaiduTest(
  config: BaiduPanConfig
): Promise<BaiduPanUserInfo> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanUserInfo>("vault_baidu_test", { config });
}

export async function vaultBaiduSync(
  config: BaiduPanConfig
): Promise<BaiduPanSyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘同步仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanSyncReport>("vault_baidu_sync", { config });
}

export async function vaultBaiduBackup(
  config: BaiduPanConfig,
  backupRoot: string,
  timestampedSubfolder = false
): Promise<BaiduPanSyncReport> {
  if (!isTauriRuntime()) {
    throw new Error("百度网盘云备份仅在原生客户端（桌面端/安卓端）可用");
  }
  return invoke<BaiduPanSyncReport>("vault_baidu_backup", {
    config,
    backupRoot,
    timestampedSubfolder,
  });
}

// --- Android Native In-App Reader WebView Bridge ---

interface DocRunAndroidNativeBridge {
  isEinkEdition?: () => boolean;
  setVolumePagingEnabled?: (enabled: boolean) => void;
  setImmersiveFullscreen?: (enabled: boolean) => void;
  installApk?: (filePath: string) => boolean;
  consumePendingIntent?: () => string;
  openExternalUrl?: (url: string) => void;
  baiduOpenOAuth?: (authUrl: string) => void;
  readerOpenWebview?: (url: string) => void;
  readerWebviewFetch?: (requestId: string, url: string) => void;
  readerWebviewCapture?: (requestId: string) => void;
}

export type AndroidIncomingIntent =
  | { type: "open_file"; fileName: string; content: string }
  | { type: "open_ebook"; fileName: string; cachePath: string }
  | { type: "open_url"; url: string; title?: string }
  | { type: "share_text"; title?: string; text: string };

const pendingAndroidReaderCalls = new Map<
  string,
  (result: WebviewFetchResult) => void
>();
const androidReaderPushListeners = new Set<
  (result: WebviewFetchResult) => void
>();
const androidIntentListeners = new Set<
  (intent: AndroidIncomingIntent) => void
>();
const androidBaiduOAuthListeners = new Set<(payload: { url: string }) => void>();
const androidHardwarePageTurnListeners = new Set<(delta: -1 | 1) => void>();
let androidReaderBridgeWired = false;

function getAndroidNativeBridge(): DocRunAndroidNativeBridge | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    DocRunAndroid?: DocRunAndroidNativeBridge;
    __docrunResolveAndroidReader?: (
      reqId: string,
      res: WebviewFetchResult
    ) => void;
    __docrunPushAndroidReader?: (res: WebviewFetchResult) => void;
    __docrunAndroidIntent?: (intent: AndroidIncomingIntent) => void;
    __docrunBaiduOAuth?: (payload: { url: string }) => void;
    __docrunHardwarePageTurn?: (delta: number) => void;
  };
  if (!androidReaderBridgeWired && w.DocRunAndroid) {
    androidReaderBridgeWired = true;
    w.__docrunResolveAndroidReader = (reqId, res) => {
      const resolver = pendingAndroidReaderCalls.get(reqId);
      if (resolver) {
        pendingAndroidReaderCalls.delete(reqId);
        resolver(res);
      }
    };
    w.__docrunPushAndroidReader = (res) => {
      for (const listener of androidReaderPushListeners) {
        listener(res);
      }
    };
    w.__docrunAndroidIntent = (intent) => {
      for (const listener of androidIntentListeners) {
        listener(intent);
      }
    };
    w.__docrunBaiduOAuth = (payload) => {
      for (const listener of androidBaiduOAuthListeners) {
        listener(payload);
      }
    };
    w.__docrunHardwarePageTurn = (delta) => {
      const dir: -1 | 1 = delta < 0 ? -1 : 1;
      for (const listener of androidHardwarePageTurnListeners) {
        listener(dir);
      }
    };
  }
  return w.DocRunAndroid ?? null;
}

export function onAndroidHardwarePageTurn(
  handler: (delta: -1 | 1) => void
): () => void {
  const bridge = getAndroidNativeBridge();
  androidHardwarePageTurnListeners.add(handler);
  try {
    bridge?.setVolumePagingEnabled?.(true);
  } catch {
    // ignore
  }
  return () => {
    androidHardwarePageTurnListeners.delete(handler);
    if (androidHardwarePageTurnListeners.size === 0) {
      try {
        bridge?.setVolumePagingEnabled?.(false);
      } catch {
        // ignore
      }
    }
  };
}

export function setAndroidImmersiveFullscreen(enabled: boolean): void {
  getAndroidNativeBridge()?.setImmersiveFullscreen?.(enabled);
}

export function consumeAndroidPendingIntent(): AndroidIncomingIntent | null {
  const bridge = getAndroidNativeBridge();
  if (!bridge?.consumePendingIntent) return null;
  try {
    const raw = bridge.consumePendingIntent();
    if (!raw) return null;
    return JSON.parse(raw) as AndroidIncomingIntent;
  } catch {
    return null;
  }
}

export function onAndroidIntent(
  handler: (intent: AndroidIncomingIntent) => void
): () => void {
  getAndroidNativeBridge();
  androidIntentListeners.add(handler);
  return () => {
    androidIntentListeners.delete(handler);
  };
}

export function onAndroidReaderPush(
  handler: (result: WebviewFetchResult) => void
): () => void {
  getAndroidNativeBridge();
  androidReaderPushListeners.add(handler);
  return () => {
    androidReaderPushListeners.delete(handler);
  };
}

// --- Reader IPC Wrappers (with browser-preview in-memory fallback) ---

const MOCK_ARTICLES: Record<string, LoadedArticle> = {};

export async function readerFetchUrl(url: string): Promise<FetchedPage> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<FetchedPage>("/api/reader/fetch", {
        url,
      });
      if (res) return res;
    }
    throw new Error("纯浏览器预览模式受跨域限制，请连接桌面端伴侣服务或在桌面端打开网页。");
  }
  return invoke<FetchedPage>("reader_fetch_url", { url });
}

export async function readerOpenWebview(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  const androidBridge = getAndroidNativeBridge();
  if (androidBridge?.readerOpenWebview) {
    androidBridge.readerOpenWebview(trimmed);
    return;
  }
  if (!isTauriRuntime()) {
    window.open(trimmed, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("reader_open_webview", { url: trimmed });
}

export async function readerWebviewFetch(
  url: string
): Promise<WebviewFetchResult> {
  const androidBridge = getAndroidNativeBridge();
  if (androidBridge?.readerWebviewFetch) {
    const reqId = `ar-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<WebviewFetchResult>((resolve) => {
      const timeout = window.setTimeout(() => {
        if (pendingAndroidReaderCalls.delete(reqId)) {
          resolve({
            status: "needs_verification",
            final_url: url,
            html: "",
            reason: "内置网页加载超时，请在页面中完成验证后点击「提取正文」",
          });
        }
      }, 8000);
      pendingAndroidReaderCalls.set(reqId, (res) => {
        window.clearTimeout(timeout);
        resolve(res);
      });
      androidBridge.readerWebviewFetch?.(reqId, url);
    });
  }
  if (!isTauriRuntime()) {
    throw new Error("当前环境不支持原生 WebView 抓取");
  }
  return invoke<WebviewFetchResult>("reader_webview_fetch", { url });
}

export async function readerWebviewCapture(): Promise<WebviewFetchResult> {
  const androidBridge = getAndroidNativeBridge();
  if (androidBridge?.readerWebviewCapture) {
    const reqId = `ac-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<WebviewFetchResult>((resolve) => {
      const timeout = window.setTimeout(() => {
        if (pendingAndroidReaderCalls.delete(reqId)) {
          resolve({
            status: "needs_verification",
            final_url: "",
            html: "",
            reason: "提取正文超时，请重试",
          });
        }
      }, 8000);
      pendingAndroidReaderCalls.set(reqId, (res) => {
        window.clearTimeout(timeout);
        resolve(res);
      });
      androidBridge.readerWebviewCapture?.(reqId);
    });
  }
  if (!isTauriRuntime()) {
    throw new Error("当前环境不支持从内置浏览窗口提取正文");
  }
  return invoke<WebviewFetchResult>("reader_webview_capture");
}

export interface EbookImportResponse {
  format: string;
  title: string;
  author: string | null;
  chapter_count: number;
  article: LoadedArticle;
  saved_note_rel_path: string | null;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function readerImportEbookFile(
  filePath: string,
  saveMarkdownNote = false
): Promise<EbookImportResponse> {
  if (!isTauriRuntime()) {
    throw new Error("纯浏览器模式请通过文件选择器导入电子书");
  }
  return invoke<EbookImportResponse>("reader_import_ebook", {
    filePath,
    saveMarkdownNote,
  });
}

export async function readerImportEbookBytes(
  fileName: string,
  bytes: Uint8Array,
  saveMarkdownNote = false
): Promise<EbookImportResponse> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookImportResponse>(
        "/api/reader/import-ebook",
        {
          file_name: fileName,
          bytes_base64: uint8ToBase64(bytes),
          save_markdown_note: saveMarkdownNote,
        }
      );
      if (res) return res;
    }
    throw new Error("请连接桌面伴侣服务或在桌面/安卓应用内导入电子书");
  }
  return invoke<EbookImportResponse>("reader_import_ebook_bytes", {
    fileName,
    bytes: Array.from(bytes),
    saveMarkdownNote,
  });
}

export async function pickAndImportEbook(
  saveMarkdownNote = false
): Promise<EbookImportResponse | null> {
  // Desktop Tauri: native OS file dialog (zero JS memory copy for large books!)
  if (isTauriRuntime() && !isMobilePlatform()) {
    const selected = await openDialog({
      multiple: false,
      directory: false,
      title: "选择 EPUB / AZW3 / MOBI 电子书",
      filters: [
        {
          name: "电子书 (EPUB / AZW3 / MOBI)",
          extensions: ["epub", "azw3", "mobi", "kf8", "azw"],
        },
      ],
    });
    if (!selected || Array.isArray(selected)) return null;
    return readerImportEbookFile(selected, saveMarkdownNote);
  }

  // Android Tauri & Mobile Web/PWA: native <input type="file"> picker
  return new Promise<EbookImportResponse | null>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept =
      ".epub,.azw3,.mobi,.kf8,.azw,application/epub+zip,application/x-mobipocket-ebook,application/octet-stream";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      try {
        const buf = await file.arrayBuffer();
        const res = await readerImportEbookBytes(
          file.name,
          new Uint8Array(buf),
          saveMarkdownNote
        );
        resolve(res);
      } catch (err) {
        reject(err);
      }
    };
    input.click();
  });
}

// --- Native Non-Destructive E-Book Bookshelf & On-Demand Chapter IPC ---

export interface EbookTocEntry {
  index: number;
  title: string;
  href: string;
}

export interface EbookBookMeta {
  id: string;
  format: string;
  title: string;
  author: string | null;
  publisher: string | null;
  language: string | null;
  cover_data_url: string | null;
  file_name: string;
  file_size: number;
  chapter_count: number;
  toc: EbookTocEntry[];
  current_chapter: number;
  current_progress: number;
  added_at_unix: number;
  last_read_unix: number;
  reading_secs?: number;
  content_hash?: string | null;
  already_existed?: boolean;
}

export interface EbookChapterPayload {
  book_id: string;
  chapter_index: number;
  total_chapters: number;
  title: string;
  href: string;
  html: string;
  styles: string[];
}

export interface EbookProgressState {
  book_id: string;
  current_chapter: number;
  current_progress: number;
  last_read_unix: number;
  reading_secs?: number;
}

export async function ebookListBooks(): Promise<EbookBookMeta[]> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookBookMeta[]>("/api/ebook/list");
      if (res) return res;
    }
    return [];
  }
  return invoke<EbookBookMeta[]>("ebook_list_books");
}

export async function ebookImportFile(filePath: string): Promise<EbookBookMeta> {
  if (!isTauriRuntime()) {
    throw new Error("纯浏览器模式请通过文件选择器导入电子书");
  }
  return invoke<EbookBookMeta>("ebook_import_file", { filePath });
}

export async function ebookImportBytes(
  fileName: string,
  bytes: Uint8Array
): Promise<EbookBookMeta> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookBookMeta>("/api/ebook/import", {
        file_name: fileName,
        bytes_base64: uint8ToBase64(bytes),
      });
      if (res) return res;
    }
    throw new Error("请连接桌面伴侣服务或在桌面/安卓应用内导入电子书");
  }
  return invoke<EbookBookMeta>("ebook_import_bytes", {
    fileName,
    bytes: Array.from(bytes),
  });
}

export async function ebookGetChapter(
  bookId: string,
  chapterIndex: number
): Promise<EbookChapterPayload> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookChapterPayload>(
        "/api/ebook/chapter",
        { book_id: bookId, chapter_index: chapterIndex }
      );
      if (res) return res;
    }
    throw new Error("无法加载章节");
  }
  return invoke<EbookChapterPayload>("ebook_get_chapter", {
    bookId,
    chapterIndex,
  });
}

export async function ebookUpdateProgress(
  bookId: string,
  chapterIndex: number,
  progress: number,
  addReadingSecs?: number
): Promise<EbookProgressState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookProgressState>(
        "/api/ebook/progress",
        {
          book_id: bookId,
          chapter_index: chapterIndex,
          progress,
          add_reading_secs: addReadingSecs ?? 0,
        }
      );
      if (res) return res;
    }
    throw new Error("无法保存阅读进度");
  }
  return invoke<EbookProgressState>("ebook_update_progress", {
    bookId,
    chapterIndex,
    progress,
    addReadingSecs: addReadingSecs ?? 0,
  });
}

export async function ebookReadPdfBlobUrl(bookId: string): Promise<string> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (!companion) {
      throw new Error("无法加载 PDF 文件");
    }
    const resp = await fetch(
      `${companion.url.replace(/\/+$/, "")}/api/ebook/pdf`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-DocRun-Token": companion.token,
        },
        body: JSON.stringify({ book_id: bookId }),
      }
    );
    if (!resp.ok) {
      throw new Error(`加载 PDF 失败 (HTTP ${resp.status})`);
    }
    const buf = await resp.arrayBuffer();
    return URL.createObjectURL(new Blob([buf], { type: "application/pdf" }));
  }
  const raw = await invoke<ArrayBuffer>("ebook_read_pdf_bytes", { bookId });
  return URL.createObjectURL(new Blob([raw], { type: "application/pdf" }));
}

export async function ebookDeleteBook(bookId: string): Promise<void> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      await companionApiFetch("/api/ebook/delete", { book_id: bookId });
      return;
    }
    return;
  }
  await invoke("ebook_delete_book", { bookId });
}

export interface EbookBookmark {
  id: string;
  book_id: string;
  chapter_index: number;
  chapter_title: string;
  progress: number;
  excerpt: string;
  created_at_unix: number;
}

export interface EbookAnnotation {
  id: string;
  book_id: string;
  chapter_index: number;
  chapter_title: string;
  quote: string;
  note: string;
  color: "amber" | "sky" | "emerald" | "rose" | string;
  created_at_unix: number;
}

export interface EbookAnnotationsState {
  bookmarks: EbookBookmark[];
  annotations: EbookAnnotation[];
}

export interface EbookSearchHit {
  chapter_index: number;
  chapter_title: string;
  snippet: string;
  match_count: number;
}

export async function ebookListAnnotations(
  bookId: string
): Promise<EbookAnnotationsState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookAnnotationsState>(
        "/api/ebook/annotations",
        { book_id: bookId }
      );
      if (res) return res;
    }
    return { bookmarks: [], annotations: [] };
  }
  return invoke<EbookAnnotationsState>("ebook_list_annotations", { bookId });
}

export async function ebookAddBookmark(params: {
  bookId: string;
  chapterIndex: number;
  chapterTitle: string;
  progress: number;
  excerpt: string;
}): Promise<EbookAnnotationsState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookAnnotationsState>(
        "/api/ebook/bookmark/add",
        {
          book_id: params.bookId,
          chapter_index: params.chapterIndex,
          chapter_title: params.chapterTitle,
          progress: params.progress,
          excerpt: params.excerpt,
        }
      );
      if (res) return res;
    }
    return { bookmarks: [], annotations: [] };
  }
  return invoke<EbookAnnotationsState>("ebook_add_bookmark", {
    bookId: params.bookId,
    chapterIndex: params.chapterIndex,
    chapterTitle: params.chapterTitle,
    progress: params.progress,
    excerpt: params.excerpt,
  });
}

export async function ebookDeleteBookmark(
  bookId: string,
  bookmarkId: string
): Promise<EbookAnnotationsState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookAnnotationsState>(
        "/api/ebook/bookmark/delete",
        { book_id: bookId, bookmark_id: bookmarkId }
      );
      if (res) return res;
    }
    return { bookmarks: [], annotations: [] };
  }
  return invoke<EbookAnnotationsState>("ebook_delete_bookmark", {
    bookId,
    bookmarkId,
  });
}

export async function ebookAddAnnotation(params: {
  bookId: string;
  chapterIndex: number;
  chapterTitle: string;
  quote: string;
  note: string;
  color: string;
}): Promise<EbookAnnotationsState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookAnnotationsState>(
        "/api/ebook/annotation/add",
        {
          book_id: params.bookId,
          chapter_index: params.chapterIndex,
          chapter_title: params.chapterTitle,
          quote: params.quote,
          note: params.note,
          color: params.color,
        }
      );
      if (res) return res;
    }
    return { bookmarks: [], annotations: [] };
  }
  return invoke<EbookAnnotationsState>("ebook_add_annotation", {
    bookId: params.bookId,
    chapterIndex: params.chapterIndex,
    chapterTitle: params.chapterTitle,
    quote: params.quote,
    note: params.note,
    color: params.color,
  });
}

export async function ebookUpdateAnnotationNote(
  bookId: string,
  annotationId: string,
  note: string
): Promise<EbookAnnotationsState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookAnnotationsState>(
        "/api/ebook/annotation/note",
        { book_id: bookId, annotation_id: annotationId, note }
      );
      if (res) return res;
    }
    return { bookmarks: [], annotations: [] };
  }
  return invoke<EbookAnnotationsState>("ebook_update_annotation_note", {
    bookId,
    annotationId,
    note,
  });
}

export async function ebookDeleteAnnotation(
  bookId: string,
  annotationId: string
): Promise<EbookAnnotationsState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookAnnotationsState>(
        "/api/ebook/annotation/delete",
        { book_id: bookId, annotation_id: annotationId }
      );
      if (res) return res;
    }
    return { bookmarks: [], annotations: [] };
  }
  return invoke<EbookAnnotationsState>("ebook_delete_annotation", {
    bookId,
    annotationId,
  });
}

export async function ebookSearchText(
  bookId: string,
  query: string,
  maxHits = 80
): Promise<EbookSearchHit[]> {
  if (!query.trim()) return [];
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<EbookSearchHit[]>("/api/ebook/search", {
        book_id: bookId,
        query,
        max_hits: maxHits,
      });
      if (res) return res;
    }
    return [];
  }
  return invoke<EbookSearchHit[]>("ebook_search_text", {
    bookId,
    query,
    maxHits,
  });
}

export async function pickAndImportBookToShelf(): Promise<EbookBookMeta | null> {
  if (isTauriRuntime() && !isMobilePlatform()) {
    const selected = await openDialog({
      multiple: false,
      directory: false,
      title: "选择电子书 / 漫画 / PDF 文档",
      filters: [
        {
          name: "电子书与文档 (EPUB / AZW3 / MOBI / TXT / CBZ / PDF)",
          extensions: ["epub", "azw3", "mobi", "kf8", "azw", "txt", "cbz", "pdf"],
        },
      ],
    });
    if (!selected || Array.isArray(selected)) return null;
    return ebookImportFile(selected);
  }

  return new Promise<EbookBookMeta | null>((resolve, reject) => {
    let settled = false;
    const finish = (v: EbookBookMeta | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const input = document.createElement("input");
    input.type = "file";
    input.accept =
      ".epub,.azw3,.mobi,.kf8,.azw,.txt,.cbz,.pdf,application/epub+zip,application/x-mobipocket-ebook,application/pdf,text/plain,application/vnd.comicbook+zip,application/octet-stream";
    input.oncancel = () => finish(null);
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      try {
        const buf = await file.arrayBuffer();
        const meta = await ebookImportBytes(file.name, new Uint8Array(buf));
        finish(meta);
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    };
    input.click();
  });
}

// --- RSS / Atom Subscription IPC Wrappers ---

export interface RssFeed {
  id: string;
  url: string;
  title: string;
  site_url: string | null;
  description: string | null;
  category: string | null;
  last_fetched_unix: number;
  last_error: string | null;
  unread_count: number;
}

export interface RssItem {
  id: string;
  feed_id: string;
  feed_title: string;
  title: string;
  link: string;
  author: string | null;
  published: string | null;
  published_unix: number;
  summary: string;
  content_html: string | null;
  is_read: boolean;
  is_starred?: boolean;
}

export interface RssState {
  feeds: RssFeed[];
  items: RssItem[];
}

export async function rssListState(): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/state");
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_list_state");
}

export async function rssSubscribe(
  url: string,
  category?: string
): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/subscribe", {
        url,
        category: category ?? null,
      });
      if (res) return res;
    }
    throw new Error("请连接桌面伴侣服务或在桌面/安卓端订阅 RSS");
  }
  return invoke<RssState>("rss_subscribe", {
    url,
    category: category ?? null,
  });
}

export async function rssRefreshAll(): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/refresh", {});
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_refresh_all");
}

export async function rssRefreshFeed(feedId: string): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/refresh", {
        feed_id: feedId,
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_refresh_feed", { feedId });
}

export async function rssUnsubscribe(feedId: string): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/unsubscribe", {
        feed_id: feedId,
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_unsubscribe", { feedId });
}

export async function rssMarkRead(params: {
  itemId?: string;
  feedId?: string;
  read: boolean;
}): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/mark-read", {
        item_id: params.itemId ?? null,
        feed_id: params.feedId ?? null,
        read: params.read,
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_mark_read", {
    itemId: params.itemId ?? null,
    feedId: params.feedId ?? null,
    read: params.read,
  });
}

export async function rssSetStarred(
  itemId: string,
  starred: boolean
): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/star", {
        item_id: itemId,
        starred,
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_set_starred", { itemId, starred });
}

export async function rssUpdateFeed(params: {
  feedId: string;
  title?: string;
  category?: string | null;
  updateCategory?: boolean;
}): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/update-feed", {
        feed_id: params.feedId,
        title: params.title ?? null,
        category: params.category ?? null,
        update_category: Boolean(params.updateCategory),
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_update_feed", {
    feedId: params.feedId,
    title: params.title ?? null,
    category: params.category ?? null,
    updateCategory: Boolean(params.updateCategory),
  });
}

export async function rssImportOpml(opmlXml: string): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/import-opml", {
        opml_xml: opmlXml,
      });
      if (res) return res;
    }
    throw new Error("请连接桌面伴侣服务或在桌面/安卓端导入 OPML");
  }
  return invoke<RssState>("rss_import_opml", { opmlXml });
}

export async function rssExportOpml(): Promise<string> {
  if (!isTauriRuntime()) {
    const cfg = getCompanionClientConfig();
    if (cfg) {
      const resp = await fetch(
        `${cfg.url.replace(/\/+$/, "")}/api/rss/export-opml`,
        { headers: { "X-DocRun-Token": cfg.token } }
      );
      if (resp.ok) return resp.text();
    }
    return "";
  }
  return invoke<string>("rss_export_opml");
}

export async function readerSaveArticle(params: {
  sourceUrl: string;
  title: string;
  byline: string | null;
  siteName: string | null;
  cleanedHtml: string;
}): Promise<LoadedArticle> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<LoadedArticle>("/api/reader/save", {
        url: params.sourceUrl,
        title: params.title,
        byline: params.byline,
        site_name: params.siteName,
        clean_html: params.cleanedHtml,
      });
      if (res) return res;
    }
    const existing = Object.values(MOCK_ARTICLES).find(
      (a) => a.meta.source_url === params.sourceUrl
    );
    const id = existing?.meta.id ?? crypto.randomUUID();
    const loaded: LoadedArticle = {
      meta: {
        id,
        source_url: params.sourceUrl,
        title: params.title,
        byline: params.byline,
        site_name: params.siteName,
        saved_at_unix: Math.floor(Date.now() / 1000),
        html_rel_path: `${id}.html`,
      },
      html: params.cleanedHtml,
      highlights: existing?.highlights ?? [],
    };
    MOCK_ARTICLES[id] = loaded;
    return loaded;
  }
  return invoke<LoadedArticle>("reader_save_article", {
    sourceUrl: params.sourceUrl,
    title: params.title,
    byline: params.byline,
    siteName: params.siteName,
    cleanedHtml: params.cleanedHtml,
  });
}

export async function readerListArticles(): Promise<SavedArticle[]> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      try {
        const res = await companionApiFetch<SavedArticle[]>("/api/reader/articles");
        if (res) return res;
      } catch {
        // fallback
      }
    }
    return Object.values(MOCK_ARTICLES)
      .map((a) => a.meta)
      .sort((a, b) => b.saved_at_unix - a.saved_at_unix);
  }
  return invoke<SavedArticle[]>("reader_list_articles");
}

export async function readerLoadArticle(
  articleId: string
): Promise<LoadedArticle> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<LoadedArticle>("/api/reader/load", {
        article_id: articleId,
      });
      if (res) return res;
    }
    const found = MOCK_ARTICLES[articleId];
    if (!found) throw new Error("文章未找到");
    return found;
  }
  return invoke<LoadedArticle>("reader_load_article", { articleId });
}

export async function readerDeleteArticle(articleId: string): Promise<void> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      await companionApiFetch("/api/reader/delete", { article_id: articleId });
      return;
    }
    delete MOCK_ARTICLES[articleId];
    return;
  }
  await invoke("reader_delete_article", { articleId });
}

export async function readerPruneUnannotatedArticles(): Promise<number> {
  if (!isTauriRuntime()) {
    const items = await readerListArticles();
    let removed = 0;
    for (const item of items) {
      try {
        const loaded = await readerLoadArticle(item.id);
        if (loaded.highlights.length === 0) {
          await readerDeleteArticle(item.id);
          removed += 1;
        }
      } catch {
        // ignore missing item
      }
    }
    return removed;
  }
  return invoke<number>("reader_prune_unannotated_articles");
}

export async function readerAddHighlight(params: {
  articleId: string;
  exactQuote: string;
  prefix: string;
  suffix: string;
  color: string;
  note?: string | null;
}): Promise<HighlightAnnotation> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<HighlightAnnotation>(
        "/api/reader/highlight/add",
        {
          article_id: params.articleId,
          quote: params.exactQuote,
          prefix: params.prefix,
          suffix: params.suffix,
          color: params.color,
          note: params.note ?? null,
        }
      );
      if (res) return res;
    }
    const hl: HighlightAnnotation = {
      id: crypto.randomUUID(),
      article_id: params.articleId,
      exact_quote: params.exactQuote,
      prefix: params.prefix,
      suffix: params.suffix,
      color: params.color,
      note: params.note ?? null,
      created_at_unix: Math.floor(Date.now() / 1000),
    };
    MOCK_ARTICLES[params.articleId]?.highlights.push(hl);
    return hl;
  }
  return invoke<HighlightAnnotation>("reader_add_highlight", {
    articleId: params.articleId,
    exactQuote: params.exactQuote,
    prefix: params.prefix,
    suffix: params.suffix,
    color: params.color,
    note: params.note ?? null,
  });
}

export async function readerDeleteHighlight(
  articleId: string,
  highlightId: string
): Promise<void> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      await companionApiFetch("/api/reader/highlight/delete", {
        article_id: articleId,
        highlight_id: highlightId,
      });
      return;
    }
    const art = MOCK_ARTICLES[articleId];
    if (art) {
      art.highlights = art.highlights.filter((h) => h.id !== highlightId);
    }
    return;
  }
  await invoke("reader_delete_highlight", { articleId, highlightId });
}

export async function readerUpdateHighlightNote(
  articleId: string,
  highlightId: string,
  note: string | null
): Promise<HighlightAnnotation> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<HighlightAnnotation>(
        "/api/reader/highlight/note",
        { article_id: articleId, highlight_id: highlightId, note }
      );
      if (res) return res;
    }
    const art = MOCK_ARTICLES[articleId];
    const found = art?.highlights.find((h) => h.id === highlightId);
    if (!found) throw new Error("高亮未找到");
    found.note = note?.trim() || null;
    return { ...found };
  }
  return invoke<HighlightAnnotation>("reader_update_highlight_note", {
    articleId,
    highlightId,
    note,
  });
}

export async function readerFetchImageBlobUrl(
  imageUrl: string,
  refererUrl?: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const payload = await invoke<CachedImagePayload>("reader_fetch_image", {
      imageUrl,
      refererUrl: refererUrl ?? null,
    });
    const blob = new Blob([new Uint8Array(payload.bytes)], {
      type: payload.mime || "image/png",
    });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export interface LocalizedImagesResult {
  saved: Record<string, string>;
  failed: number;
}

export async function readerLocalizeImages(params: {
  targetDirRel: string;
  imageUrls: string[];
  refererUrl?: string;
}): Promise<LocalizedImagesResult> {
  if (!isTauriRuntime() || params.imageUrls.length === 0) {
    return { saved: {}, failed: 0 };
  }
  return invoke<LocalizedImagesResult>("reader_localize_images", {
    targetDirRel: params.targetDirRel,
    imageUrls: params.imageUrls,
    refererUrl: params.refererUrl ?? null,
  });
}

// --- Vault Backups, Trash, Version History, Git Sync & Global Replace ---

export async function vaultCreateBackup(
  label?: string,
  maxBackups?: number
): Promise<BackupSnapshot> {
  if (!isTauriRuntime()) {
    return {
      id: `mock-${Date.now()}`,
      label: label || "手动备份",
      created_at_unix: Math.floor(Date.now() / 1000),
      file_count: Object.keys(MOCK_NOTES).length,
      total_bytes: Object.values(MOCK_NOTES).reduce((a, b) => a + b.length, 0),
    };
  }
  return invoke<BackupSnapshot>("vault_create_backup", {
    label: label ?? null,
    maxBackups: maxBackups ?? 10,
  });
}

export async function vaultListBackups(): Promise<BackupSnapshot[]> {
  if (!isTauriRuntime()) return [];
  return invoke<BackupSnapshot[]>("vault_list_backups");
}

export async function vaultRestoreBackup(
  backupId: string
): Promise<BackupSnapshot> {
  if (!isTauriRuntime()) {
    throw new Error("浏览器预览模式不支持本地备份还原");
  }
  return invoke<BackupSnapshot>("vault_restore_backup", { backupId });
}

export async function vaultDeleteBackup(backupId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("vault_delete_backup", { backupId });
}

export async function vaultListTrash(): Promise<TrashItem[]> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<TrashItem[]>("/api/vault/trash");
      if (res) return res;
    }
    return [];
  }
  return invoke<TrashItem[]>("vault_list_trash");
}

export async function vaultRestoreTrash(trashId: string): Promise<string> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ rel_path: string }>(
        "/api/vault/trash/restore",
        { trash_id: trashId }
      );
      if (res) return res.rel_path;
    }
    throw new Error("浏览器预览模式不支持回收站还原");
  }
  return invoke<string>("vault_restore_trash", { trashId });
}

export async function vaultPurgeTrash(trashId: string): Promise<void> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      await companionApiFetch("/api/vault/trash/purge", { trash_id: trashId });
    }
    return;
  }
  await invoke("vault_purge_trash", { trashId });
}

export async function vaultEmptyTrash(): Promise<number> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ count: number }>(
        "/api/vault/trash/empty",
        {}
      );
      if (res) return res.count;
    }
    return 0;
  }
  return invoke<number>("vault_empty_trash");
}

export async function vaultListHistory(
  relPath: string
): Promise<NoteRevision[]> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<NoteRevision[]>("/api/vault/history", {
        rel_path: relPath,
      });
      if (res) return res;
    }
    return [];
  }
  return invoke<NoteRevision[]>("vault_list_history", { relPath });
}

export async function vaultReadRevision(
  relPath: string,
  revId: string
): Promise<string> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<{ content: string }>(
        "/api/vault/revision",
        { rel_path: relPath, rev_id: revId }
      );
      if (res) return res.content;
    }
    return "";
  }
  return invoke<string>("vault_read_revision", { relPath, revId });
}

export async function vaultGitStatus(): Promise<GitVaultStatus> {
  if (!isTauriRuntime()) {
    return {
      git_available: false,
      is_repo: false,
      branch: null,
      remote_url: null,
      changed_files: [],
      ahead: 0,
      behind: 0,
    };
  }
  return invoke<GitVaultStatus>("vault_git_status");
}

export async function vaultGitInit(): Promise<GitSyncResult> {
  if (!isTauriRuntime()) {
    return { ok: false, summary: "仅桌面端支持 Git 初始化", stdout: "", stderr: "" };
  }
  return invoke<GitSyncResult>("vault_git_init");
}

export async function vaultGitSync(params: {
  commitMessage: string;
  doPull: boolean;
  doPush: boolean;
}): Promise<GitSyncResult> {
  if (!isTauriRuntime()) {
    return { ok: false, summary: "仅桌面端支持 Git 同步", stdout: "", stderr: "" };
  }
  return invoke<GitSyncResult>("vault_git_sync", {
    commitMessage: params.commitMessage,
    doPull: params.doPull,
    doPush: params.doPush,
  });
}

export async function vaultGitSetRemote(
  remoteUrl: string
): Promise<GitSyncResult> {
  if (!isTauriRuntime()) {
    return { ok: false, summary: "仅桌面端支持 Git 远程配置", stdout: "", stderr: "" };
  }
  return invoke<GitSyncResult>("vault_git_set_remote", { remoteUrl });
}

export async function vaultFindReplaceAll(params: {
  query: string;
  replacement: string;
  useRegex: boolean;
  caseSensitive: boolean;
  dryRun: boolean;
}): Promise<VaultReplaceReport> {
  if (!isTauriRuntime()) {
    return {
      total_matches: 0,
      files_affected: 0,
      applied: !params.dryRun,
      files: [],
    };
  }
  return invoke<VaultReplaceReport>("vault_find_replace_all", {
    query: params.query,
    replacement: params.replacement,
    useRegex: params.useRegex,
    caseSensitive: params.caseSensitive,
    dryRun: params.dryRun,
  });
}

// --- EmEditor-Style Large File Streaming & Local File Helpers ---

export interface LargeFileInfo {
  path: string;
  file_name: string;
  byte_size: number;
  total_lines: number;
  detected_encoding: string;
  has_bom: boolean;
  detected_eol: string;
  detected_delimiter: string | null;
  preview_lines: string[];
}

export interface FileChunkLine {
  line_number: number;
  byte_offset: number;
  text: string;
}

export interface LargeFileChunk {
  path: string;
  encoding: string;
  start_line: number;
  end_line: number;
  start_byte: number;
  end_byte: number;
  total_bytes: number;
  eof: boolean;
  lines: FileChunkLine[];
}

export interface LargeFileSearchHit {
  line_number: number;
  byte_offset: number;
  text: string;
}

export interface LargeFileSearchResult {
  total_matched_lines: number;
  truncated: boolean;
  scanned_lines: number;
  hits: LargeFileSearchHit[];
}

export interface LargeFileTransformResult {
  output_path: string;
  input_lines: number;
  output_lines: number;
  output_bytes: number;
}

export interface LargeFileSplitResult {
  output_files: string[];
  total_parts: number;
  total_lines: number;
}

export type LargeFileTransformOp =
  | {
      kind: "sort_lines";
      descending: boolean;
      numeric: boolean;
      by_length: boolean;
      case_sensitive: boolean;
    }
  | { kind: "dedup_lines"; case_sensitive: boolean }
  | { kind: "remove_empty_lines"; trim_whitespace: boolean }
  | {
      kind: "filter_lines";
      query: string;
      is_regex: boolean;
      case_sensitive: boolean;
      invert: boolean;
    }
  | {
      kind: "convert_encoding_eol";
      target_encoding: string;
      target_eol: string;
      add_bom: boolean;
    };

export async function pickLocalFile(params?: {
  title?: string;
  multiple?: boolean;
  directory?: boolean;
  filters?: { name: string; extensions: string[] }[];
}): Promise<string[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    title: params?.title ?? "选择本地文件",
    multiple: params?.multiple ?? false,
    directory: params?.directory ?? false,
    filters: params?.filters,
  });
  if (!picked) return null;
  return Array.isArray(picked) ? picked : [picked];
}

export async function pickSavePath(params?: {
  title?: string;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
}): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const picked = await save({
    title: params?.title ?? "选择输出文件",
    defaultPath: params?.defaultPath,
    filters: params?.filters,
  });
  return typeof picked === "string" ? picked : null;
}

export async function largeFileInspect(path: string): Promise<LargeFileInfo> {
  if (!isTauriRuntime()) {
    throw new Error("超大文件原生流式读取仅在桌面端 (Tauri) 可用");
  }
  return invoke<LargeFileInfo>("large_file_inspect", { path });
}

export async function largeFileReadChunk(params: {
  path: string;
  startLine: number;
  maxLines: number;
  byteOffset?: number | null;
  encoding?: string | null;
}): Promise<LargeFileChunk> {
  if (!isTauriRuntime()) {
    throw new Error("超大文件流式读取仅在桌面端 (Tauri) 可用");
  }
  return invoke<LargeFileChunk>("large_file_read_chunk", {
    path: params.path,
    startLine: params.startLine,
    maxLines: params.maxLines,
    byteOffset: params.byteOffset ?? null,
    encoding: params.encoding ?? null,
  });
}

export async function largeFileSearch(params: {
  path: string;
  query: string;
  isRegex: boolean;
  caseSensitive: boolean;
  invertMatch: boolean;
  maxHits: number;
  encoding?: string | null;
}): Promise<LargeFileSearchResult> {
  if (!isTauriRuntime()) {
    throw new Error("超大文件流式搜索仅在桌面端 (Tauri) 可用");
  }
  return invoke<LargeFileSearchResult>("large_file_search", {
    path: params.path,
    query: params.query,
    isRegex: params.isRegex,
    caseSensitive: params.caseSensitive,
    invertMatch: params.invertMatch,
    maxHits: params.maxHits,
    encoding: params.encoding ?? null,
  });
}

export async function largeFileTransform(params: {
  inputPath: string;
  outputPath: string;
  op: LargeFileTransformOp;
  encoding?: string | null;
}): Promise<LargeFileTransformResult> {
  if (!isTauriRuntime()) {
    throw new Error("超大文件流式处理仅在桌面端 (Tauri) 可用");
  }
  return invoke<LargeFileTransformResult>("large_file_transform", {
    inputPath: params.inputPath,
    outputPath: params.outputPath,
    op: params.op,
    encoding: params.encoding ?? null,
  });
}

export async function largeFileSplit(params: {
  inputPath: string;
  outputDir: string;
  linesPerFile?: number | null;
  bytesPerFile?: number | null;
}): Promise<LargeFileSplitResult> {
  if (!isTauriRuntime()) {
    throw new Error("文件拆分仅在桌面端 (Tauri) 可用");
  }
  return invoke<LargeFileSplitResult>("large_file_split", {
    inputPath: params.inputPath,
    outputDir: params.outputDir,
    linesPerFile: params.linesPerFile ?? null,
    bytesPerFile: params.bytesPerFile ?? null,
  });
}

export async function largeFileMerge(params: {
  inputPaths: string[];
  outputPath: string;
  insertNewlineBetween: boolean;
}): Promise<LargeFileTransformResult> {
  if (!isTauriRuntime()) {
    throw new Error("文件合并仅在桌面端 (Tauri) 可用");
  }
  return invoke<LargeFileTransformResult>("large_file_merge", {
    inputPaths: params.inputPaths,
    outputPath: params.outputPath,
    insertNewlineBetween: params.insertNewlineBetween,
  });
}

export async function readLocalTextFile(
  path: string,
  maxBytes?: number
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error("读取本地任意文件仅在桌面端 (Tauri) 可用");
  }
  return invoke<string>("read_local_text_file", {
    path,
    maxBytes: maxBytes ?? null,
  });
}

export async function writeLocalTextFile(
  path: string,
  content: string
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("写入本地任意文件仅在桌面端 (Tauri) 可用");
  }
  await invoke("write_local_text_file", { path, content });
}

export async function getLaunchOpenFiles(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<string[]>("get_launch_open_files");
  } catch {
    return [];
  }
}

export async function listenOpenFiles(
  handler: () => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  try {
    const unlisten = await listen("docrun://open-files", () => {
      handler();
    });
    return unlisten;
  } catch {
    return () => {};
  }
}

export type PickedLocalMarkdown =
  | { mode: "path"; path: string }
  | { mode: "content"; fileName: string; content: string };

/**
 * Pick a single local Markdown / text file to open directly.
 * - Desktop Tauri: returns real filesystem path for direct in-place read/write.
 * - Mobile / Web: opens browser file picker and returns `{ fileName, content }`.
 */
export async function pickLocalMarkdownFile(): Promise<PickedLocalMarkdown | null> {
  if (isTauriRuntime() && !isMobilePlatform()) {
    const selected = await openDialog({
      multiple: false,
      title: "打开本地 Markdown 文档",
      filters: [
        { name: "Markdown 与文本文档", extensions: ["md", "markdown", "txt"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    if (!selected || Array.isArray(selected)) return null;
    return { mode: "path", path: selected };
  }

  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".md,.markdown,.txt,text/markdown,text/plain";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      try {
        const content = await file.text();
        resolve({ mode: "content", fileName: file.name, content });
      } catch (err) {
        reject(err);
      }
    };
    input.click();
  });
}

/**
 * Pick one or multiple local Markdown / text files to batch-import into the current Vault.
 */
export async function pickImportMarkdownFiles(): Promise<
  Array<{ fileName: string; content: string }>
> {
  if (isTauriRuntime() && !isMobilePlatform()) {
    const selected = await openDialog({
      multiple: true,
      title: "导入 Markdown 文档到当前笔记库",
      filters: [
        { name: "Markdown 与文本文档", extensions: ["md", "markdown", "txt"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    if (!selected) return [];
    const paths = Array.isArray(selected) ? selected : [selected];
    const results: Array<{ fileName: string; content: string }> = [];
    for (const p of paths) {
      const content = await readLocalTextFile(p);
      const fileName = p.split(/[\\/]/).pop() || "imported.md";
      results.push({ fileName, content });
    }
    return results;
  }

  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".md,.markdown,.txt,text/markdown,text/plain";
    input.onchange = async () => {
      const files = Array.from(input.files ?? []);
      if (files.length === 0) {
        resolve([]);
        return;
      }
      try {
        const out: Array<{ fileName: string; content: string }> = [];
        for (const f of files) {
          out.push({ fileName: f.name, content: await f.text() });
        }
        resolve(out);
      } catch (err) {
        reject(err);
      }
    };
    input.click();
  });
}

export interface BinaryToBase64Result {
  input_path: string;
  output_path: string | null;
  byte_size: number;
  base64_len: number;
  detected_mime: string;
  suggested_ext: string;
  hex_preview: string;
  base64_text: string | null;
  inline_truncated: boolean;
}

export interface Base64ToBinaryResult {
  output_path: string;
  byte_size: number;
  detected_mime: string;
  suggested_ext: string;
  hex_preview: string;
}

export interface Base64InspectResult {
  byte_size: number;
  detected_mime: string;
  suggested_ext: string;
  hex_preview: string;
  had_data_uri: boolean;
}

export async function binaryFileToBase64(params: {
  inputPath: string;
  outputPath?: string | null;
  lineWrap?: number;
  includeDataUri?: boolean;
}): Promise<BinaryToBase64Result> {
  if (!isTauriRuntime()) {
    throw new Error("读取本地任意路径文件仅在桌面端可用");
  }
  return invoke<BinaryToBase64Result>("binary_to_base64_cmd", {
    inputPath: params.inputPath,
    outputPath: params.outputPath ?? null,
    lineWrap: params.lineWrap ?? 0,
    includeDataUri: params.includeDataUri ?? false,
  });
}

export async function base64ToBinaryFile(params: {
  base64Text?: string | null;
  inputFile?: string | null;
  outputPath: string;
}): Promise<Base64ToBinaryResult> {
  if (!isTauriRuntime()) {
    throw new Error("直接写入本地路径仅在桌面端可用");
  }
  return invoke<Base64ToBinaryResult>("base64_to_binary_cmd", {
    base64Text: params.base64Text ?? null,
    inputFile: params.inputFile ?? null,
    outputPath: params.outputPath,
  });
}

export async function inspectBase64Payload(
  base64Text: string
): Promise<Base64InspectResult> {
  if (isTauriRuntime()) {
    return invoke<Base64InspectResult>("inspect_base64_cmd", { base64Text });
  }
  // Browser-preview pure JS fallback
  const trimmed = base64Text.trim();
  const hadDataUri = /^data:[^;]+;base64,/i.test(trimmed);
  const body = hadDataUri ? trimmed.slice(trimmed.indexOf(";base64,") + 8) : trimmed;
  let clean = body.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (clean.length % 4 === 2) clean += "==";
  else if (clean.length % 4 === 3) clean += "=";
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const hexRows: string[] = [];
  const lim = Math.min(bytes.length, 64);
  for (let row = 0; row < lim; row += 16) {
    const chunk = bytes.slice(row, Math.min(row + 16, lim));
    const hex = Array.from(chunk)
      .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
      .join(" ");
    const asc = Array.from(chunk)
      .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "."))
      .join("");
    hexRows.push(`${row.toString(16).toUpperCase().padStart(4, "0")}: ${hex.padEnd(47, " ")}  ${asc}`);
  }
  return {
    byte_size: bytes.length,
    detected_mime: "application/octet-stream",
    suggested_ext: "bin",
    hex_preview: hexRows.join("\n"),
    had_data_uri: hadDataUri,
  };
}

export interface SystemFontInfo {
  family: string;
  monospace: boolean;
  cjk: boolean;
}

export async function listSystemFonts(): Promise<SystemFontInfo[]> {
  if (isTauriRuntime()) {
    return invoke<SystemFontInfo[]>("list_system_fonts");
  }
  // Browser fallback using Chromium Local Font Access API if available
  const win = window as unknown as {
    queryLocalFonts?: () => Promise<{ family: string }[]>;
  };
  if (typeof win.queryLocalFonts === "function") {
    try {
      const fonts = await win.queryLocalFonts();
      const seen = new Set<string>();
      const out: SystemFontInfo[] = [];
      for (const f of fonts) {
        const fam = f.family?.trim();
        if (!fam || seen.has(fam.toLowerCase())) continue;
        seen.add(fam.toLowerCase());
        const lower = fam.toLowerCase();
        out.push({
          family: fam,
          monospace: /mono|code|consolas|courier|menlo|iosevka|hack/.test(lower),
          cjk: /cjk|sc|cn|song|hei|kai|ming|pingfang|yahei|misans|harmony|wenkai|sarasa|[\u4e00-\u9fff]/.test(
            lower
          ),
        });
      }
      return out.sort((a, b) => a.family.localeCompare(b.family));
    } catch {
      return [];
    }
  }
  return [];
}

// --- Application Update Check & Auto-Download ---

export interface AppUpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at: string;
  asset_name: string | null;
  asset_url: string | null;
  asset_size: number;
  expected_sha256?: string | null;
}

export interface AppUpdateProgress {
  downloaded: number;
  total: number;
  percent: number;
}

export interface AppUpdateDownloadResult {
  saved_path: string;
  file_name: string;
  byte_size: number;
  sha256?: string;
  verified?: boolean;
}

export async function toggleWindowMaximize(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("toggle_window_maximize");
}

export async function setWindowBackgroundColor(hex: string): Promise<void> {
  if (!isTauriRuntime() || isMobilePlatform()) return;
  try {
    await invoke("set_window_background_color", { hex });
  } catch {
    // Ignore on older backends or unsupported platforms
  }
}

export async function appCheckUpdate(
  edition: "standard" | "eink",
  mirrorUrl?: string
): Promise<AppUpdateInfo> {
  if (!isTauriRuntime()) {
    const resp = await fetch(
      "https://api.github.com/repos/minedeed/docrun/releases/latest",
      { headers: { Accept: "application/vnd.github+json" } }
    );
    if (!resp.ok) {
      throw new Error(`检查更新失败 (HTTP ${resp.status})`);
    }
    const data = (await resp.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      published_at?: string;
    };
    const latest = (data.tag_name ?? "0.1.0").replace(/^v/i, "");
    return {
      current_version: "0.1.0",
      latest_version: latest,
      has_update: latest !== "0.1.0",
      release_name: data.name || data.tag_name || latest,
      release_notes: data.body || "",
      release_url: data.html_url || "https://github.com/minedeed/docrun/releases",
      published_at: data.published_at || "",
      asset_name: null,
      asset_url: null,
      asset_size: 0,
      expected_sha256: null,
    };
  }
  return invoke<AppUpdateInfo>("app_check_update", {
    edition,
    mirrorUrl: mirrorUrl?.trim() ? mirrorUrl.trim() : null,
  });
}

export async function appDownloadUpdate(
  downloadUrl: string,
  fileName: string,
  expectedSha256?: string | null,
  mirrorUrl?: string
): Promise<AppUpdateDownloadResult> {
  if (!isTauriRuntime()) {
    window.open(downloadUrl, "_blank", "noopener,noreferrer");
    return { saved_path: "", file_name: fileName, byte_size: 0 };
  }
  return invoke<AppUpdateDownloadResult>("app_download_update", {
    downloadUrl,
    fileName,
    expectedSha256: expectedSha256?.trim() ? expectedSha256.trim() : null,
    mirrorUrl: mirrorUrl?.trim() ? mirrorUrl.trim() : null,
  });
}

export interface AppUpdateInstallResult {
  installed: boolean;
  needs_restart: boolean;
  message: string;
}

export async function appInstallDownloadedUpdate(
  savedPath: string
): Promise<AppUpdateInstallResult> {
  const bridge = getAndroidNativeBridge();
  if (bridge?.installApk) {
    const ok = await bridge.installApk(savedPath);
    return {
      installed: ok,
      needs_restart: false,
      message: ok ? "已拉起安卓系统安装界面。" : "无法拉起系统安装器。",
    };
  }
  if (!isTauriRuntime()) {
    return {
      installed: false,
      needs_restart: false,
      message: "请在下载目录手动运行安装包。",
    };
  }
  return invoke<AppUpdateInstallResult>("app_open_downloaded_update", {
    path: savedPath,
  });
}

export async function appRelaunch(): Promise<void> {
  if (!isTauriRuntime()) {
    window.location.reload();
    return;
  }
  await invoke("app_relaunch");
}

export async function onAppUpdateProgress(
  handler: (progress: AppUpdateProgress) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<AppUpdateProgress>("app://update-progress", (e) => {
    handler(e.payload);
  });
}

// ============================================================================
// Global Highlights Hub, Reading Note Sync & Dictionary Lookup
// ============================================================================

export interface UnifiedHighlightItem {
  id: string;
  source_kind: "article" | "ebook" | string;
  source_id: string;
  source_title: string;
  source_author?: string | null;
  source_url?: string | null;
  source_format?: string | null;
  chapter_index?: number | null;
  chapter_title?: string | null;
  quote: string;
  note?: string | null;
  color: string;
  created_at_unix: number;
}

export interface ReadingNoteSyncResult {
  rel_path: string;
  count: number;
  created: boolean;
}

export interface TextLookupResult {
  query: string;
  phonetic?: string | null;
  translation: string;
  definitions: string[];
  provider: string;
}

export async function readerListAllHighlights(): Promise<UnifiedHighlightItem[]> {
  if (!isTauriRuntime()) return [];
  return invoke<UnifiedHighlightItem[]>("reader_list_all_highlights");
}

export async function readerSyncReadingNote(
  sourceKind: string,
  sourceId: string
): Promise<ReadingNoteSyncResult> {
  if (!isTauriRuntime()) {
    throw new Error("当前预览模式不支持生成本地读书笔记");
  }
  return invoke<ReadingNoteSyncResult>("reader_sync_reading_note", {
    sourceKind,
    sourceId,
  });
}

export async function readerLookupText(
  text: string,
  targetLang?: string
): Promise<TextLookupResult> {
  if (!isTauriRuntime()) {
    throw new Error("请在桌面端或移动端应用中调用在线词典查词");
  }
  return invoke<TextLookupResult>("reader_lookup_text", {
    text,
    targetLang: targetLang ?? null,
  });
}

// ============================================================================
// Sync Conflict Discovery & Vault Activity Calendar / Heatmap
// ============================================================================

export interface SyncConflictPair {
  conflict_rel_path: string;
  original_rel_path: string;
  conflict_modified_unix: number;
  original_exists: boolean;
}

export async function vaultListSyncConflicts(): Promise<SyncConflictPair[]> {
  if (!isTauriRuntime()) return [];
  return invoke<SyncConflictPair[]>("vault_list_sync_conflicts");
}

export interface DailyActivityPoint {
  date: string;
  note_edits: number;
  words_estimate: number;
  has_daily_note: boolean;
  daily_note_path?: string | null;
}

export interface VaultActivityStats {
  total_notes: number;
  total_words: number;
  total_daily_notes: number;
  current_streak_days: number;
  longest_streak_days: number;
  daily_points: DailyActivityPoint[];
}

export async function vaultActivityStats(): Promise<VaultActivityStats> {
  if (!isTauriRuntime()) {
    return {
      total_notes: 0,
      total_words: 0,
      total_daily_notes: 0,
      current_streak_days: 0,
      longest_streak_days: 0,
      daily_points: [],
    };
  }
  return invoke<VaultActivityStats>("vault_activity_stats");
}

// ============================================================================
// App-Local Encrypted Credential Store
// ============================================================================

export async function secureStoreGet(key: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>("secure_store_get", { key });
}

export async function secureStoreSet(
  key: string,
  value: string | null
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("secure_store_set", { key, value });
}

export async function secureStoreGetAll(): Promise<Record<string, string>> {
  if (!isTauriRuntime()) return {};
  return invoke<Record<string, string>>("secure_store_get_all");
}

// ============================================================================
// BYOK Local & Cloud AI Assistant (Ollama / OpenAI-Compatible Streaming)
// ============================================================================

export interface AiChatMessage {
  role: "system" | "user" | "assistant" | string;
  content: string;
}

export interface AiChatRequest {
  base_url: string;
  api_key?: string;
  model: string;
  messages: AiChatMessage[];
  temperature?: number;
}

export type AiStreamEvent =
  | { kind: "delta"; text: string }
  | { kind: "done"; full_text: string }
  | { kind: "error"; message: string };

export async function aiListModels(
  baseUrl: string,
  apiKey?: string
): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return invoke<string[]>("ai_list_models", {
    baseUrl,
    apiKey: apiKey?.trim() ? apiKey.trim() : null,
  });
}

export async function aiChatStream(
  requestId: string,
  request: AiChatRequest,
  onEvent: (ev: AiStreamEvent) => void
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error("AI 助手需要桌面端或移动端 Tauri 运行时");
  }
  const ch = new Channel<AiStreamEvent>();
  ch.onmessage = (ev) => onEvent(ev);
  return invoke<string>("ai_chat_stream", {
    requestId,
    request,
    onEvent: ch,
  });
}

export async function aiStopChat(requestId: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("ai_stop_chat", { requestId });
}

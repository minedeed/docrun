import { invoke } from "@tauri-apps/api/core";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isMobilePlatform, isTauriRuntime } from "./transport";
import { isRemoteLinkClientConnected, remoteLinkClientRpc } from "./remoteLink";
import type {
  AcpConfigOption,
  AcpEvent,
  AcpModeInfo,
  AcpModelInfo,
  AcpPermissionOption,
  AcpPromptResult,
  AcpToolDiff,
} from "./acp";

export const AI_WORKBENCH_EVENT_NAME = "ai-workbench://event";

export type AgentProviderKind =
  | "antigravity"
  | "custom_acp"
  | "codex"
  | "claude";

export interface AgentProviderInfo {
  id: AgentProviderKind;
  name: string;
  protocol: string;
  available: boolean;
  supported_now: boolean;
  binary_path: string | null;
  description: string;
}

export interface ActiveToolCallSnapshot {
  tool_call_id: string;
  name: string;
  tool_kind: string;
  status: string;
  title: string;
  path?: string;
  raw_input?: string;
  output_text?: string;
  diff?: AcpToolDiff;
}

export interface ActiveTurnSnapshot {
  turn_id?: string | null;
  streaming: boolean;
  seq: number;
  content: string;
  thought: string;
  tool_calls: ActiveToolCallSnapshot[];
}

export interface PendingPermissionSnapshot {
  request_id: string;
  session_id: string;
  tool_call_id?: string | null;
  title: string;
  tool_kind: string;
  tool_name: string;
  raw_input?: string;
  options: AcpPermissionOption[];
}

export interface RemoteSshConfig {
  host: string;
  user?: string | null;
  port?: number | null;
  identityFile?: string | null;
  remoteAgyPath?: string | null;
}

export interface SshHostEntry {
  alias: string;
  hostname?: string | null;
  user?: string | null;
  port?: number | null;
  identityFile?: string | null;
}

export interface CliQuotaBucket {
  id: string;
  name: string;
  window: string;
  remainingPercent: number;
  usedPercent: number;
  resetTime?: string | null;
  description?: string | null;
}

export interface CliQuotaGroup {
  name: string;
  description?: string | null;
  buckets: CliQuotaBucket[];
}

export interface CliQuotaSnapshot {
  available: boolean;
  sourceLabel: string;
  fetchedAt: number;
  description?: string | null;
  groups: CliQuotaGroup[];
  error?: string | null;
}

export interface WorkbenchThreadStatus {
  thread_id: string;
  provider: AgentProviderKind;
  connected: boolean;
  streaming?: boolean;
  has_sent_prompt?: boolean;
  session_id: string | null;
  binary_path: string | null;
  agent_name: string | null;
  agent_version: string | null;
  tier_name: string | null;
  cwd: string | null;
  remote?: RemoteSshConfig | null;
  sandbox: boolean;
  auto_approve: boolean;
  config_options: AcpConfigOption[];
  modes: AcpModeInfo[];
  current_mode_id: string | null;
  models: AcpModelInfo[];
  current_model_id: string | null;
  active_turn?: ActiveTurnSnapshot | null;
  pending_permissions?: PendingPermissionSnapshot[];
}

export interface AiWorkbenchEvent {
  thread_id: string;
  seq?: number;
  event: AcpEvent;
}

export interface WorkspaceInfo {
  path: string;
  name: string;
  exists: boolean;
  is_git_repo: boolean;
  git_root: string | null;
  branch: string | null;
  dirty_count: number;
  remote_agy_path?: string | null;
  error?: string | null;
}

export interface WorktreeCreateResult {
  worktree_path: string;
  branch_name: string;
  base_branch: string | null;
}

export interface WorktreeMergeResult {
  merged_branch: string;
  target_branch: string;
  auto_committed: boolean;
  cleaned_up: boolean;
  summary: string;
}

export interface GitChangeEntry {
  path: string;
  status: string;
  staged: boolean;
  untracked: boolean;
  additions: number;
  deletions: number;
}

export interface GitChangesSnapshot {
  is_git_repo: boolean;
  branch: string | null;
  files: GitChangeEntry[];
  total_additions: number;
  total_deletions: number;
}

export interface ProjectFileEntry {
  rel_path: string;
  name: string;
  ext: string;
}

export interface LocalFilePreview {
  path: string;
  file_name: string;
  is_markdown: boolean;
  content: string;
  truncated: boolean;
  line_start?: number | null;
  line_end?: number | null;
}

export function isAiWorkbenchDesktopSupported(): boolean {
  return isTauriRuntime() && !isMobilePlatform();
}

export function isAiWorkbenchRemoteSupported(): boolean {
  return isTauriRuntime() && isRemoteLinkClientConnected();
}

export function isAiWorkbenchAvailable(): boolean {
  return isAiWorkbenchDesktopSupported() || isAiWorkbenchRemoteSupported();
}

async function callAiWb<T>(
  method: string,
  params?: Record<string, unknown>,
  timeoutSecs = 45
): Promise<T> {
  if (isAiWorkbenchDesktopSupported()) {
    return invoke<T>(method, params);
  }
  if (isAiWorkbenchRemoteSupported()) {
    return remoteLinkClientRpc<T>(method, params, timeoutSecs);
  }
  throw new Error("AI 工作台模式需要桌面端本机 CLI 或先联机到远程电脑");
}

export async function aiWbListProviders(
  customBinary?: string
): Promise<AgentProviderInfo[]> {
  if (!isAiWorkbenchAvailable()) return [];
  return callAiWb<AgentProviderInfo[]>("ai_wb_list_providers", {
    customBinary: customBinary?.trim() ? customBinary.trim() : null,
  });
}

export async function aiWbCliQuota(
  customBinary?: string,
  remote?: RemoteSshConfig | null
): Promise<CliQuotaSnapshot> {
  if (!isAiWorkbenchAvailable()) {
    return {
      available: false,
      sourceLabel: "桌面端",
      fetchedAt: 0,
      groups: [],
      error: "AI 工作台模式仅支持桌面端或已联机主机",
    };
  }
  return callAiWb<CliQuotaSnapshot>("ai_wb_cli_quota", {
    customBinary: customBinary?.trim() ? customBinary.trim() : null,
    remote: remote ?? null,
  });
}

export async function aiWbListSshHosts(): Promise<SshHostEntry[]> {
  if (!isAiWorkbenchAvailable()) return [];
  return callAiWb<SshHostEntry[]>("ai_wb_list_ssh_hosts");
}

export async function aiWbDefaultProjectsDir(): Promise<string> {
  if (!isAiWorkbenchAvailable()) return "";
  return callAiWb<string>("ai_wb_default_projects_dir");
}

export async function aiWbCreateProjectWorkspace(opts: {
  parentDir: string;
  projectName: string;
  initGit?: boolean;
}): Promise<WorkspaceInfo> {
  return callAiWb<WorkspaceInfo>("ai_wb_create_project_workspace", {
    parentDir: opts.parentDir,
    projectName: opts.projectName,
    initGit: opts.initGit ?? true,
  });
}

export async function aiWbInspectWorkspace(
  path: string,
  remote?: RemoteSshConfig | null
): Promise<WorkspaceInfo> {
  if (!isAiWorkbenchAvailable()) {
    return {
      path,
      name: path.split(/[\\/]/).filter(Boolean).pop() || path,
      exists: false,
      is_git_repo: false,
      git_root: null,
      branch: null,
      dirty_count: 0,
      remote_agy_path: null,
      error: "AI 工作台模式仅支持桌面端或已联机主机",
    };
  }
  return callAiWb<WorkspaceInfo>("ai_wb_inspect_workspace", {
    path,
    remote: remote ?? null,
  });
}

export async function aiWbThreadStatus(
  threadId: string,
  provider?: AgentProviderKind
): Promise<WorkbenchThreadStatus> {
  if (!isAiWorkbenchAvailable()) {
    return {
      thread_id: threadId,
      provider: provider ?? "antigravity",
      connected: false,
      streaming: false,
      has_sent_prompt: false,
      session_id: null,
      binary_path: null,
      agent_name: null,
      agent_version: null,
      tier_name: null,
      cwd: null,
      sandbox: false,
      auto_approve: true,
      config_options: [],
      modes: [],
      current_mode_id: null,
      models: [],
      current_model_id: null,
      active_turn: null,
      pending_permissions: [],
    };
  }
  return callAiWb<WorkbenchThreadStatus>("ai_wb_thread_status", {
    threadId,
    provider: provider ?? "antigravity",
  });
}

export async function aiWbConnectThread(opts: {
  threadId: string;
  provider: AgentProviderKind;
  cwd: string;
  customBinary?: string;
  sandbox?: boolean;
  autoApprove?: boolean;
  remote?: RemoteSshConfig | null;
}): Promise<WorkbenchThreadStatus> {
  return callAiWb<WorkbenchThreadStatus>(
    "ai_wb_connect_thread",
    {
      threadId: opts.threadId,
      provider: opts.provider,
      cwd: opts.cwd,
      customBinary: opts.customBinary?.trim() ? opts.customBinary.trim() : null,
      sandbox: opts.sandbox ?? false,
      autoApprove: opts.autoApprove ?? true,
      remote: opts.remote ?? null,
    },
    90
  );
}

export async function aiWbDisconnectThread(threadId: string): Promise<boolean> {
  if (!isAiWorkbenchAvailable()) return false;
  return callAiWb<boolean>("ai_wb_disconnect_thread", { threadId });
}

export interface AiPromptImage {
  data: string;
  mimeType: string;
}

export interface ClipboardImagePayload {
  data: string;
  mimeType: string;
  name: string;
}

/** Read image(s) directly from the OS native clipboard (Wayland/X11/macOS/Windows fallback). */
export async function aiWbReadClipboardImages(): Promise<ClipboardImagePayload[]> {
  if (!isAiWorkbenchDesktopSupported()) return [];
  return invoke<ClipboardImagePayload[]>("ai_wb_read_clipboard_images");
}

export async function aiWbSendPrompt(
  threadId: string,
  prompt: string,
  images?: AiPromptImage[],
  turnId?: string | null
): Promise<AcpPromptResult> {
  return callAiWb<AcpPromptResult>(
    "ai_wb_send_prompt",
    {
      threadId,
      prompt,
      images: images && images.length > 0 ? images : null,
      turnId: turnId?.trim() ? turnId.trim() : null,
    },
    300
  );
}

export async function aiWbCancelThread(threadId: string): Promise<boolean> {
  if (!isAiWorkbenchAvailable()) return false;
  return callAiWb<boolean>("ai_wb_cancel_thread", { threadId });
}

export async function aiWbSetConfigOption(
  threadId: string,
  configId: string,
  value: string
): Promise<AcpConfigOption[]> {
  if (!isAiWorkbenchAvailable()) return [];
  return callAiWb<AcpConfigOption[]>("ai_wb_set_config_option", {
    threadId,
    configId,
    value,
  });
}

export async function aiWbSetMode(
  threadId: string,
  modeId: string
): Promise<boolean> {
  if (!isAiWorkbenchAvailable()) return false;
  return callAiWb<boolean>("ai_wb_set_mode", { threadId, modeId });
}

export async function aiWbRespondPermission(
  threadId: string,
  requestId: string,
  optionId?: string | null
): Promise<boolean> {
  if (!isAiWorkbenchAvailable()) return false;
  return callAiWb<boolean>("ai_wb_respond_permission", {
    threadId,
    requestId,
    optionId: optionId ?? null,
  });
}

/** Toggle live auto-approve on an active thread. Returns true if the process was disconnected to re-enable prompts. */
export async function aiWbSetAutoApprove(
  threadId: string,
  enabled: boolean
): Promise<boolean> {
  if (!isAiWorkbenchAvailable()) return false;
  return callAiWb<boolean>("ai_wb_set_auto_approve", {
    threadId,
    enabled,
  });
}

export async function aiWbCreateWorktree(opts: {
  repoPath: string;
  threadId: string;
  branchHint?: string;
  remote?: RemoteSshConfig | null;
}): Promise<WorktreeCreateResult> {
  if (!isAiWorkbenchAvailable()) {
    throw new Error("Git Worktree 隔离需要桌面端或已联机主机");
  }
  return callAiWb<WorktreeCreateResult>("ai_wb_create_worktree", {
    repoPath: opts.repoPath,
    threadId: opts.threadId,
    branchHint: opts.branchHint?.trim() ? opts.branchHint.trim() : null,
    remote: opts.remote ?? null,
  });
}

export async function aiWbRemoveWorktree(opts: {
  repoPath: string;
  worktreePath: string;
  deleteBranch?: boolean;
  branchName?: string | null;
  remote?: RemoteSshConfig | null;
}): Promise<boolean> {
  if (!isAiWorkbenchAvailable()) return false;
  return callAiWb<boolean>("ai_wb_remove_worktree", {
    repoPath: opts.repoPath,
    worktreePath: opts.worktreePath,
    deleteBranch: opts.deleteBranch ?? false,
    branchName: opts.branchName ?? null,
    remote: opts.remote ?? null,
  });
}

export async function aiWbMergeWorktree(opts: {
  repoPath: string;
  worktreePath: string;
  branchName: string;
  commitMessage?: string;
  cleanupWorktree?: boolean;
  remote?: RemoteSshConfig | null;
}): Promise<WorktreeMergeResult> {
  if (!isAiWorkbenchAvailable()) {
    throw new Error("Git Worktree 合并需要桌面端或已联机主机");
  }
  return callAiWb<WorktreeMergeResult>("ai_wb_merge_worktree", {
    repoPath: opts.repoPath,
    worktreePath: opts.worktreePath,
    branchName: opts.branchName,
    commitMessage: opts.commitMessage?.trim() ? opts.commitMessage.trim() : null,
    cleanupWorktree: opts.cleanupWorktree ?? true,
    remote: opts.remote ?? null,
  });
}

export async function aiWbGitChanges(
  cwd: string,
  remote?: RemoteSshConfig | null
): Promise<GitChangesSnapshot> {
  if (!isAiWorkbenchAvailable()) {
    return {
      is_git_repo: false,
      branch: null,
      files: [],
      total_additions: 0,
      total_deletions: 0,
    };
  }
  return callAiWb<GitChangesSnapshot>("ai_wb_git_changes", {
    cwd,
    remote: remote ?? null,
  });
}

export async function aiWbGitFileDiff(
  cwd: string,
  relPath: string,
  untracked = false,
  remote?: RemoteSshConfig | null
): Promise<string> {
  if (!isAiWorkbenchAvailable()) return "";
  return callAiWb<string>("ai_wb_git_file_diff", {
    cwd,
    relPath,
    untracked,
    remote: remote ?? null,
  });
}

export async function aiWbGitRevertFile(
  cwd: string,
  relPath: string,
  untracked = false,
  remote?: RemoteSshConfig | null
): Promise<boolean> {
  if (!isAiWorkbenchAvailable()) return false;
  return callAiWb<boolean>("ai_wb_git_revert_file", {
    cwd,
    relPath,
    untracked,
    remote: remote ?? null,
  });
}

export async function aiWbListProjectFiles(
  cwd: string,
  query = "",
  limit = 40,
  remote?: RemoteSshConfig | null
): Promise<ProjectFileEntry[]> {
  if (!isAiWorkbenchAvailable()) return [];
  return callAiWb<ProjectFileEntry[]>("ai_wb_list_project_files", {
    cwd,
    query,
    limit,
    remote: remote ?? null,
  });
}

export async function aiWbReadContextFile(
  cwd: string,
  relPath: string,
  maxBytes = 48 * 1024,
  remote?: RemoteSshConfig | null
): Promise<string> {
  return callAiWb<string>("ai_wb_read_context_file", {
    cwd,
    relPath,
    maxBytes,
    remote: remote ?? null,
  });
}

export async function aiWbReadLocalFilePreview(
  rawHref: string,
  cwd?: string | null,
  remote?: RemoteSshConfig | null
): Promise<LocalFilePreview> {
  return callAiWb<LocalFilePreview>("ai_wb_read_local_file_preview", {
    rawHref,
    cwd: cwd?.trim() ? cwd.trim() : null,
    remote: remote ?? null,
  });
}

export async function aiWbLoadState(): Promise<string | null> {
  if (!isAiWorkbenchAvailable()) return null;
  return callAiWb<string | null>("ai_wb_load_state");
}

export async function aiWbSaveState(jsonPayload: string): Promise<void> {
  if (!isAiWorkbenchAvailable()) return;
  await callAiWb<unknown>("ai_wb_save_state", { jsonPayload });
}

export interface AiWorkbenchStatePatch {
  upsertProject?: unknown;
  upsertThread?: unknown;
  deleteThreadId?: string;
  floatingChats?: unknown;
  activeProjectId?: string;
  activeThreadId?: string;
  defaultAutoApprove?: boolean;
  defaultProjectOutputDir?: string;
  projectIdForMemories?: string;
  memories?: unknown;
}

export async function aiWbPatchState(
  patch: AiWorkbenchStatePatch
): Promise<void> {
  if (!isAiWorkbenchAvailable()) return;
  await callAiWb<unknown>("ai_wb_patch_state", { patch });
}

export async function aiWbOpenFloatingWindow(opts: {
  winId: string;
  title: string;
  width?: number;
  height?: number;
  alwaysOnTop?: boolean;
  bootstrapJson?: string | null;
}): Promise<boolean> {
  if (!isAiWorkbenchDesktopSupported()) return false;
  return invoke<boolean>("ai_wb_open_floating_window", {
    winId: opts.winId,
    title: opts.title,
    width: opts.width ?? 540,
    height: opts.height ?? 580,
    alwaysOnTop: opts.alwaysOnTop ?? false,
    bootstrapJson: opts.bootstrapJson ?? null,
  });
}

export async function aiWbPrewarmFloatingWindow(): Promise<boolean> {
  if (!isAiWorkbenchDesktopSupported()) return false;
  return invoke<boolean>("ai_wb_prewarm_floating_window");
}

export async function aiWbMarkStandbyReady(): Promise<boolean> {
  if (!isAiWorkbenchDesktopSupported()) return false;
  return invoke<boolean>("ai_wb_mark_standby_ready");
}

export async function aiWbTakeFloatingBootstrap(
  winId: string
): Promise<string | null> {
  if (!isAiWorkbenchDesktopSupported()) return null;
  return invoke<string | null>("ai_wb_take_floating_bootstrap", { winId });
}

export async function aiWbRevealFloatingWindow(): Promise<boolean> {
  if (!isAiWorkbenchDesktopSupported()) return false;
  return invoke<boolean>("ai_wb_reveal_floating_window");
}

export interface BindFloatingWindowPayload {
  winId: string;
  bootstrapJson?: string | null;
}

export async function onBindFloatingWindow(
  handler: (payload: BindFloatingWindowPayload) => void
): Promise<UnlistenFn> {
  if (!isAiWorkbenchDesktopSupported()) return () => {};
  return listen<BindFloatingWindowPayload>(
    "ai-workbench://bind-floating-window",
    (event) => handler(event.payload)
  );
}

export async function aiWbCloseFloatingWindow(winId: string): Promise<boolean> {
  if (!isAiWorkbenchDesktopSupported()) return false;
  return invoke<boolean>("ai_wb_close_floating_window", { winId });
}

export async function aiWbFocusFloatingWindow(winId: string): Promise<boolean> {
  if (!isAiWorkbenchDesktopSupported()) return false;
  return invoke<boolean>("ai_wb_focus_floating_window", { winId });
}

export async function aiWbShowMainWindow(
  openAiMode?: boolean
): Promise<boolean> {
  if (!isAiWorkbenchDesktopSupported()) return false;
  return invoke<boolean>("ai_wb_show_main_window", {
    openAiMode: openAiMode ?? false,
  });
}

export async function aiWbDockThreadToMain(
  threadId: string,
  sourceWinId: string
): Promise<boolean> {
  if (!isAiWorkbenchDesktopSupported()) return false;
  return invoke<boolean>("ai_wb_dock_thread_to_main", {
    threadId,
    sourceWinId,
  });
}

export async function onAiWorkbenchEvent(
  handler: (ev: AiWorkbenchEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<AiWorkbenchEvent>(AI_WORKBENCH_EVENT_NAME, (event) => {
    handler(event.payload);
  });
}

export async function onAiWorkbenchStateChanged(
  handler: (payload: { sourceLabel: string }) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<{ sourceLabel: string }>(
    "ai-workbench://state-changed",
    (event) => handler(event.payload)
  );
}

export async function onAiWorkbenchDockThread(
  handler: (payload: { threadId: string; sourceWinId: string }) => void
): Promise<UnlistenFn> {
  if (!isAiWorkbenchDesktopSupported()) return () => {};
  return listen<{ threadId: string; sourceWinId: string }>(
    "ai-workbench://dock-thread",
    (event) => handler(event.payload)
  );
}

export async function onAiWorkbenchFloatingClosed(
  handler: (payload: { winId: string }) => void
): Promise<UnlistenFn> {
  if (!isAiWorkbenchDesktopSupported()) return () => {};
  return listen<{ winId: string }>(
    "ai-workbench://floating-window-closed",
    (event) => handler(event.payload)
  );
}

export async function onTrayOpenAi(handler: () => void): Promise<UnlistenFn> {
  if (!isAiWorkbenchDesktopSupported()) return () => {};
  return listen("docrun://tray-open-ai", () => handler());
}

export interface FloatingDragPayload {
  active: boolean;
  sourceWinId?: string;
  threadId?: string;
  mode?: "window" | "tab";
  title?: string;
}

export async function emitFloatingDragState(
  payload: FloatingDragPayload
): Promise<void> {
  if (!isAiWorkbenchDesktopSupported()) return;
  await emit("ai-workbench://drag-state", payload).catch(() => {});
}

export async function onFloatingDragState(
  handler: (payload: FloatingDragPayload) => void
): Promise<UnlistenFn> {
  if (!isAiWorkbenchDesktopSupported()) return () => {};
  return listen<FloatingDragPayload>("ai-workbench://drag-state", (event) => {
    handler(event.payload);
  });
}

import type { AcpUsage } from "./ipc/acp";
import type {
  AgentProviderKind,
  CliQuotaBucket,
  CliQuotaGroup,
  CliQuotaSnapshot,
  RemoteSshConfig,
} from "./ipc/aiWorkbench";
import type { AcpChatTurn, AcpToolCallState } from "./acpHelpers";

export interface AiFolder {
  id: string;
  name: string;
  /** Parent folder id, or null for root level (supports unlimited nesting). */
  parentId: string | null;
  collapsed?: boolean;
  createdAt: number;
}

export interface AiMemoryItem {
  id: string;
  content: string;
  createdAt: number;
}

export interface AiProject {
  id: string;
  name: string;
  path: string;
  /** Optional SSH remote Linux target; omitted/null means a local workspace directory. */
  remote?: RemoteSshConfig | null;
  /** Optional containing folder id, or null/undefined for root level. */
  folderId?: string | null;
  /** Persistent per-project memories automatically injected on fresh CLI sessions. */
  memories?: AiMemoryItem[];
  isGitRepo: boolean;
  branch?: string | null;
  collapsed?: boolean;
  addedAt: number;
}

/** Normalize optional SSH remote config into a clean object or null. */
export function sanitizeRemoteSshConfig(
  raw: unknown
): RemoteSshConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const host = typeof r.host === "string" ? r.host.trim() : "";
  if (!host) return null;
  const user =
    typeof r.user === "string" && r.user.trim() ? r.user.trim() : undefined;
  const port =
    typeof r.port === "number" &&
    Number.isInteger(r.port) &&
    r.port > 0 &&
    r.port <= 65535
      ? r.port
      : undefined;
  const identityFile =
    typeof r.identityFile === "string" && r.identityFile.trim()
      ? r.identityFile.trim()
      : undefined;
  const remoteAgyPath =
    typeof r.remoteAgyPath === "string" && r.remoteAgyPath.trim()
      ? r.remoteAgyPath.trim()
      : undefined;
  return {
    host,
    ...(user ? { user } : {}),
    ...(port ? { port } : {}),
    ...(identityFile ? { identityFile } : {}),
    ...(remoteAgyPath ? { remoteAgyPath } : {}),
  };
}

export interface PrimaryCliQuotaSummary {
  group: CliQuotaGroup;
  fiveHour: CliQuotaBucket | null;
  weekly: CliQuotaBucket | null;
  /** Highest used percentage among the active group's windows (0..100). */
  peakUsedPercent: number;
  /** Compact inline summary such as `5h 13% · 周 38%`. */
  compactLabel: string;
}

/** Pick the quota group matching the active model (falling back to the first group). */
export function selectPrimaryCliQuota(
  quota: CliQuotaSnapshot | null | undefined,
  activeModelName?: string | null
): PrimaryCliQuotaSummary | null {
  if (!quota || !quota.available || quota.groups.length === 0) return null;
  const needle = (activeModelName ?? "").trim().toLowerCase();
  let matched: CliQuotaGroup | undefined;

  if (needle) {
    // 1) Exact model mention inside group description (e.g. "Models within this group: Gemini Neon, ...")
    matched = quota.groups.find((g) =>
      (g.description ?? "").toLowerCase().includes(needle)
    );
    // 2) Family keyword heuristic
    if (!matched) {
      const isThirdParty =
        needle.includes("claude") ||
        needle.includes("sonnet") ||
        needle.includes("opus") ||
        needle.includes("haiku") ||
        needle.includes("gpt") ||
        needle.includes("openai");
      if (isThirdParty) {
        matched = quota.groups.find((g) =>
          /claude|gpt/i.test(`${g.name} ${g.description ?? ""}`)
        );
      } else {
        matched = quota.groups.find((g) =>
          /gemini/i.test(`${g.name} ${g.description ?? ""}`)
        );
      }
    }
  }

  const group = matched ?? quota.groups[0];
  const fiveHour =
    group.buckets.find(
      (b) => b.window === "5h" || /five\s*hour|5h/i.test(`${b.id} ${b.name}`)
    ) ?? null;
  const weekly =
    group.buckets.find(
      (b) => b.window === "weekly" || /week/i.test(`${b.id} ${b.name}`)
    ) ?? null;

  const fallbackBucket = group.buckets[0] ?? null;
  const peakUsedPercent = Math.max(
    fiveHour?.usedPercent ?? 0,
    weekly?.usedPercent ?? 0,
    fallbackBucket?.usedPercent ?? 0
  );

  const parts: string[] = [];
  if (fiveHour) parts.push(`5h ${fiveHour.usedPercent}%`);
  if (weekly) parts.push(`周 ${weekly.usedPercent}%`);
  if (parts.length === 0 && fallbackBucket) {
    parts.push(`${fallbackBucket.usedPercent}%`);
  }

  return {
    group,
    fiveHour,
    weekly,
    peakUsedPercent,
    compactLabel: parts.join(" · "),
  };
}

/** Format an ISO-8601 quota reset timestamp into a concise Chinese countdown string. */
export function formatQuotaResetCountdown(
  resetTimeIso: string | null | undefined,
  nowMs = Date.now()
): string | null {
  if (!resetTimeIso?.trim()) return null;
  const targetMs = Date.parse(resetTimeIso);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 60_000) return "即将重置";
  const totalMins = Math.ceil(diffMs / 60_000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) {
    return hours > 0 ? `${days}天${hours}小时后重置` : `${days}天后重置`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}小时${mins}分后重置` : `${hours}小时后重置`;
  }
  return `${mins}分钟后重置`;
}

/** Canonical comparison key for a remote SSH config (empty string for local projects). */
export function buildRemoteSshKey(
  remote: RemoteSshConfig | null | undefined
): string {
  if (!remote || !remote.host.trim()) return "";
  return [
    remote.host.trim(),
    remote.user?.trim() ?? "",
    remote.port ? String(remote.port) : "",
    remote.identityFile?.trim() ?? "",
    remote.remoteAgyPath?.trim() ?? "",
  ].join("|");
}

/** Check whether two optional SSH remote configs point to the exact same remote connection. */
export function areRemoteSshConfigsEqual(
  a: RemoteSshConfig | null | undefined,
  b: RemoteSshConfig | null | undefined
): boolean {
  return buildRemoteSshKey(a) === buildRemoteSshKey(b);
}

/** Short display label for an SSH remote target (e.g. `ubuntu@dev-gpu` or `dev-gpu`). */
export function formatRemoteSshLabel(
  remote: RemoteSshConfig | null | undefined
): string {
  if (!remote || !remote.host.trim()) return "";
  const host = remote.host.trim();
  const base =
    host.includes("@") || !remote.user?.trim()
      ? host
      : `${remote.user.trim()}@${host}`;
  return remote.port && remote.port !== 22 ? `${base}:${remote.port}` : base;
}

/** Human-readable full location string for a local or SSH remote project. */
export function formatProjectLocation(project: Pick<AiProject, "path" | "remote">): string {
  if (project.remote?.host?.trim()) {
    return `${formatRemoteSshLabel(project.remote)}:${project.path}`;
  }
  return project.path;
}

export interface AiThreadWorktree {
  path: string;
  branch: string;
  baseBranch?: string | null;
}

export interface QueuedWorkbenchTask {
  id: string;
  prompt: string;
  attachments: AiContextAttachment[];
  createdAt: number;
}

export interface AiThread {
  id: string;
  projectId: string;
  title: string;
  titleCustomized?: boolean;
  /** Original thread ID when forked via Split Right / Split Down to explore an independent branch. */
  forkedFromThreadId?: string | null;
  provider: AgentProviderKind;
  sandbox: boolean;
  /** Full-auto mode: skip/auto-approve all tool permission requests without interrupting. */
  autoApprove?: boolean;
  /** Preferred ACP execution mode when full-auto is disabled (e.g. "default", "accept-edits", "plan"). */
  preferredModeId?: string;
  worktree?: AiThreadWorktree | null;
  turns: AcpChatTurn[];
  /** Follow-up tasks queued while the agent is busy, auto-dispatched in FIFO order. */
  queuedTasks?: QueuedWorkbenchTask[];
  usage?: AcpUsage | null;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
}

export interface AiWorkbenchPrefs {
  defaultProvider: AgentProviderKind;
  customAcpBinary: string;
  defaultProjectOutputDir: string;
  defaultSandbox: boolean;
  defaultAutoApprove: boolean;
  showInspector: boolean;
  sidebarWidth: number;
  inspectorWidth: number;
}

export interface PersistedFloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  minimized?: boolean;
  maximized?: boolean;
}

export interface PersistedFloatingChat extends PersistedFloatingRect {
  id: string;
  /** Currently active threadId in this floating window. */
  threadId: string;
  /** Ordered merged tab threadIds (classic QQ multi-chat window when length > 1). */
  threadIds?: string[];
}

export interface AiWorkbenchPersistedState {
  version: 1;
  folders: AiFolder[];
  projects: AiProject[];
  threads: AiThread[];
  activeProjectId: string | null;
  activeThreadId: string | null;
  prefs: AiWorkbenchPrefs;
  splitRoot?: WorkbenchSplitNode | null;
  focusedPaneId?: string | null;
  floatingChats?: PersistedFloatingChat[];
  inspectorFloating?: boolean;
  inspectorFloatRect?: PersistedFloatingRect | null;
}

export interface AiContextAttachment {
  id: string;
  kind: "file" | "vault_note" | "image";
  label: string;
  relPath: string;
  content?: string;
  base64Data?: string;
  mimeType?: string;
  dataUrl?: string;
  previewDataUrl?: string;
  sizeBytes?: number;
}

export const FULL_AUTO_MODE_VALUE = "__full_auto__";

export const WORKBENCH_MODE_LABELS: Record<string, string> = {
  [FULL_AUTO_MODE_VALUE]: "⚡ 全自动",
  default: "标准询问",
  "accept-edits": "自动改文件",
  auto: "智能自动",
  plan: "仅规划 (Plan)",
};

export interface UnifiedPermissionOption {
  value: string;
  label: string;
}

const DEFAULT_ACP_MODES: Array<{ id: string; name: string }> = [
  { id: "default", name: "Default" },
  { id: "accept-edits", name: "Accept Edits" },
  { id: "auto", name: "Auto" },
  { id: "plan", name: "Plan" },
];

/** Merge DocRun full-auto toggle with ACP execution modes into a single compact dropdown list. */
export function buildUnifiedPermissionOptions(
  acpModes: Array<{ id: string; name: string }> | null | undefined
): UnifiedPermissionOption[] {
  const source = acpModes && acpModes.length > 0 ? acpModes : DEFAULT_ACP_MODES;
  const out: UnifiedPermissionOption[] = [
    { value: FULL_AUTO_MODE_VALUE, label: WORKBENCH_MODE_LABELS[FULL_AUTO_MODE_VALUE] },
  ];
  const seen = new Set<string>([FULL_AUTO_MODE_VALUE]);
  for (const m of source) {
    if (!m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({
      value: m.id,
      label: WORKBENCH_MODE_LABELS[m.id] ?? m.name ?? m.id,
    });
  }
  return out;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

export function isLikelyImageFile(file: { type?: string; name?: string }): boolean {
  if (file.type && file.type.toLowerCase().startsWith("image/")) {
    return true;
  }
  return Boolean(file.name && IMAGE_EXT_RE.test(file.name.trim()));
}

export function isImageFileUriText(raw: string): boolean {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (lines.length === 0) return false;
  return lines.every((line) => {
    const cleaned = line.replace(/^file:\/\/(?:localhost)?/i, "");
    const decoded = (() => {
      try {
        return decodeURIComponent(cleaned);
      } catch {
        return cleaned;
      }
    })();
    return (
      (line.startsWith("file://") ||
        decoded.startsWith("/") ||
        /^[a-zA-Z]:[\\/]/.test(decoded)) &&
      IMAGE_EXT_RE.test(decoded)
    );
  });
}

export function extractBase64FromDataUrl(
  dataUrl: string
): { mimeType: string; base64Data: string } | null {
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
  if (!m) return null;
  return { mimeType: m[1].toLowerCase(), base64Data: m[2].trim() };
}

export function base64ClipboardImageToFile(payload: {
  data: string;
  mimeType: string;
  name: string;
}): File | null {
  try {
    const clean = payload.data.trim();
    if (!clean) return null;
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const mime = payload.mimeType?.startsWith("image/")
      ? payload.mimeType
      : "image/png";
    const name = payload.name?.trim() || "clipboard.png";
    return new File([bytes], name, { type: mime });
  } catch {
    return null;
  }
}

const MAX_IMAGE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_SEND_DIM = 2560;
const MAX_IMAGE_PREVIEW_DIM = 1920;
const MAX_PERSISTED_IMAGE_DATA_URL_CHARS = 2_400_000;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("解析图片失败"));
    img.src = src;
  });
}

function resizeImageToDataUrl(
  img: HTMLImageElement,
  maxDim: number,
  mimeType: string,
  quality: number
): string {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(1, w, h));
  const targetW = Math.max(1, Math.round(w * scale));
  const targetH = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas context unavailable");
  }
  ctx.drawImage(img, 0, 0, targetW, targetH);
  return canvas.toDataURL(mimeType, quality);
}

/** Normalize, resize if huge, and generate a lightweight preview thumbnail for a workbench image attachment. */
export async function processImageFileForWorkbench(
  file: File
): Promise<AiContextAttachment> {
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    throw new Error(`图片「${file.name}」超过 16MB 限制`);
  }
  const rawDataUrl = await readFileAsDataUrl(file);
  const parsedRaw = extractBase64FromDataUrl(rawDataUrl);
  if (!parsedRaw) {
    throw new Error(`无法解析图片「${file.name}」`);
  }

  let finalDataUrl = rawDataUrl;
  let previewDataUrl = rawDataUrl;
  try {
    if (typeof Image !== "undefined" && typeof document !== "undefined") {
      const img = await loadHtmlImage(rawDataUrl);
      const maxSide = Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height);
      const targetMime =
        parsedRaw.mimeType === "image/png" || parsedRaw.mimeType === "image/webp"
          ? parsedRaw.mimeType
          : "image/jpeg";
      if (maxSide > MAX_IMAGE_SEND_DIM || file.size > 4 * 1024 * 1024) {
        finalDataUrl = resizeImageToDataUrl(img, MAX_IMAGE_SEND_DIM, targetMime, 0.92);
      }
      // Keep original crisp pixels for chat & lightbox whenever within persistence budget;
      // only generate an HD compressed fallback for unusually huge images (never a blurry 480px thumb).
      previewDataUrl = finalDataUrl;
      if (previewDataUrl.length > MAX_PERSISTED_IMAGE_DATA_URL_CHARS) {
        previewDataUrl = resizeImageToDataUrl(
          img,
          MAX_IMAGE_PREVIEW_DIM,
          "image/jpeg",
          0.9
        );
      }
      if (previewDataUrl.length > MAX_PERSISTED_IMAGE_DATA_URL_CHARS) {
        previewDataUrl = resizeImageToDataUrl(img, 1440, "image/jpeg", 0.84);
      }
    }
  } catch {
    // Fallback to raw data URL if Image decode is unavailable (e.g. jsdom / unusual codec)
  }

  const finalParsed = extractBase64FromDataUrl(finalDataUrl) ?? parsedRaw;
  const extFromMime =
    finalParsed.mimeType.split("/")[1]?.replace("jpeg", "jpg") || "png";
  const cleanName =
    file.name && file.name.trim()
      ? file.name.trim()
      : `粘贴图片_${new Date().toTimeString().slice(0, 8).replace(/:/g, "")}.${extFromMime}`;
  const id = `img:${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const approxBytes = Math.round((finalParsed.base64Data.length * 3) / 4);

  return {
    id,
    kind: "image",
    label: cleanName,
    relPath: cleanName,
    base64Data: finalParsed.base64Data,
    mimeType: finalParsed.mimeType,
    dataUrl: finalDataUrl,
    previewDataUrl,
    sizeBytes: approxBytes,
  };
}

export interface WorkbenchSlashCommand {
  command: string;
  title: string;
  description: string;
  action: "prompt" | "mode_plan" | "new_thread" | "clear_view";
  promptTemplate?: string;
}

export const WORKBENCH_SLASH_COMMANDS: WorkbenchSlashCommand[] = [
  {
    command: "/review",
    title: "审查当前 Git 变更",
    description: "让 Agent 检查当前工作区未提交的 Diff，指出潜在 Bug 与优化建议",
    action: "prompt",
    promptTemplate:
      "请查看当前工作区的 git status 和 git diff，逐文件做一次严谨的 Code Review，重点指出潜在 Bug、边界条件、安全隐患和可改进点。",
  },
  {
    command: "/explain",
    title: "解释项目架构或选中文件",
    description: "梳理目录结构、关键模块职责与数据流",
    action: "prompt",
    promptTemplate:
      "请结合当前上下文和项目代码，清晰解释整体架构、核心模块职责和关键执行链路。",
  },
  {
    command: "/fix",
    title: "定位并修复问题",
    description: "运行测试或诊断报错，自动给出并应用修复",
    action: "prompt",
    promptTemplate:
      "请运行项目的测试/构建检查，定位报错根因并直接给出干净可靠的修复方案。",
  },
  {
    command: "/tests",
    title: "补充单元测试",
    description: "针对最近改动的核心逻辑编写边界用例并运行验证",
    action: "prompt",
    promptTemplate:
      "请检查当前工作区最近的改动，为核心逻辑补充高价值的单元测试，并运行测试确认全部通过。",
  },
  {
    command: "/plan",
    title: "切换至仅规划模式（Plan）",
    description: "先只读调研和输出设计方案，不直接修改文件",
    action: "mode_plan",
  },
  {
    command: "/new",
    title: "新建对话线程",
    description: "在当前项目下开启一条全新的独立线程",
    action: "new_thread",
  },
  {
    command: "/clear",
    title: "清空当前线程视图",
    description: "清除当前线程的历史消息记录并重置会话",
    action: "clear_view",
  },
];

export const DEFAULT_WORKBENCH_PREFS: AiWorkbenchPrefs = {
  defaultProvider: "antigravity",
  customAcpBinary: "",
  defaultProjectOutputDir: "",
  defaultSandbox: false,
  defaultAutoApprove: true,
  showInspector: true,
  sidebarWidth: 264,
  inspectorWidth: 360,
};

/** Validate a new local project directory name; returns an error message or null when valid. */
export function validateNewProjectName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return "请输入项目名称";
  if (name === "." || name === "..") return "项目名称不能为 . 或 ..";
  if (/[\\/]/.test(name)) return "项目名称不能包含路径分隔符 / 或 \\";
  if (/[<>:"|?*\x00-\x1f]/.test(name)) {
    return "项目名称不能包含 < > : \" | ? * 等非法字符";
  }
  if (/[. ]$/.test(name)) return "项目名称末尾不能是点号或空格";
  return null;
}

/** Preview the full output path for a newly created project under `outputDir`. */
export function joinProjectOutputPath(
  outputDir: string,
  projectName: string
): string {
  const dir = outputDir.trim();
  const name = projectName.trim();
  if (!dir) return name;
  if (!name) return dir;
  const usesBackslash = dir.includes("\\") && !dir.includes("/");
  const sep = usesBackslash ? "\\" : "/";
  const trimmedDir = dir.replace(/[\\/]+$/, "");
  if (!trimmedDir) return `${sep}${name}`;
  return `${trimmedDir}${sep}${name}`;
}

export const LOCAL_STORAGE_FALLBACK_KEY = "docrun_ai_workbench_state_v1";

export function createEmptyWorkbenchState(): AiWorkbenchPersistedState {
  return {
    version: 1,
    folders: [],
    projects: [],
    threads: [],
    activeProjectId: null,
    activeThreadId: null,
    prefs: { ...DEFAULT_WORKBENCH_PREFS },
  };
}

function sanitizeSplitNode(
  raw: unknown,
  validThreadIds: Set<string>,
  fallbackThreadId: string | null
): WorkbenchSplitNode | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === "leaf" && typeof obj.id === "string") {
    const tid =
      obj.threadId === null
        ? null
        : typeof obj.threadId === "string" && validThreadIds.has(obj.threadId)
          ? obj.threadId
          : fallbackThreadId;
    return { type: "leaf", id: obj.id, threadId: tid };
  }
  if (
    obj.type === "split" &&
    typeof obj.id === "string" &&
    (obj.direction === "horizontal" || obj.direction === "vertical")
  ) {
    const first = sanitizeSplitNode(obj.first, validThreadIds, fallbackThreadId);
    const second = sanitizeSplitNode(obj.second, validThreadIds, fallbackThreadId);
    if (!first && !second) return null;
    if (!first) return second;
    if (!second) return first;
    const rawRatio = typeof obj.ratio === "number" && Number.isFinite(obj.ratio) ? obj.ratio : 0.5;
    return {
      type: "split",
      id: obj.id,
      direction: obj.direction,
      ratio: Math.max(0.2, Math.min(0.8, rawRatio)),
      first,
      second,
    };
  }
  return null;
}

/** Collapse any empty leaf panes inside a multi-pane split tree so empty placeholder splits never linger. */
export function pruneEmptySplitPanes(node: WorkbenchSplitNode): WorkbenchSplitNode {
  if (node.type === "leaf") return node;
  const first = pruneEmptySplitPanes(node.first);
  const second = pruneEmptySplitPanes(node.second);
  const firstEmpty = first.type === "leaf" && first.threadId === null;
  const secondEmpty = second.type === "leaf" && second.threadId === null;
  if (firstEmpty && secondEmpty) {
    return first;
  }
  if (firstEmpty) return second;
  if (secondEmpty) return first;
  return { ...node, first, second };
}

function sanitizeFloatingRect(raw: unknown): PersistedFloatingRect | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.x !== "number" ||
    typeof r.y !== "number" ||
    typeof r.width !== "number" ||
    typeof r.height !== "number"
  ) {
    return null;
  }
  return {
    x: Math.max(8, Math.round(r.x)),
    y: Math.max(48, Math.round(r.y)),
    width: Math.max(360, Math.round(r.width)),
    height: Math.max(300, Math.round(r.height)),
    zIndex: typeof r.zIndex === "number" && Number.isFinite(r.zIndex) ? r.zIndex : 60,
    minimized: Boolean(r.minimized),
    maximized: Boolean(r.maximized),
  };
}

function sanitizeQueuedTasks(raw: unknown): QueuedWorkbenchTask[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: QueuedWorkbenchTask[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || typeof rec.prompt !== "string") continue;
    const attachments: AiContextAttachment[] = Array.isArray(rec.attachments)
      ? rec.attachments.filter(
          (a): a is AiContextAttachment =>
            Boolean(
              a &&
                typeof a === "object" &&
                typeof (a as AiContextAttachment).id === "string" &&
                typeof (a as AiContextAttachment).kind === "string" &&
                typeof (a as AiContextAttachment).label === "string" &&
                typeof (a as AiContextAttachment).relPath === "string"
            )
        )
      : [];
    if (!rec.prompt.trim() && !attachments.some((a) => a.kind === "image" && Boolean(a.base64Data))) {
      continue;
    }
    out.push({
      id: rec.id,
      prompt: rec.prompt,
      attachments,
      createdAt:
        typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : Date.now(),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function parsePersistedWorkbenchState(
  raw: string | null | undefined
): AiWorkbenchPersistedState {
  if (!raw || !raw.trim()) return createEmptyWorkbenchState();
  try {
    const parsed = JSON.parse(raw) as Partial<AiWorkbenchPersistedState>;
    const folders = Array.isArray(parsed.folders)
      ? parsed.folders.filter(
          (f): f is AiFolder =>
            Boolean(f && typeof f.id === "string" && typeof f.name === "string")
        )
      : [];
    const folderIds = new Set(folders.map((f) => f.id));
    const sanitizedFolders = folders.map((f) => ({
      ...f,
      parentId: f.parentId && folderIds.has(f.parentId) && f.parentId !== f.id ? f.parentId : null,
    }));
    const projects = Array.isArray(parsed.projects)
      ? parsed.projects
          .filter(
            (p): p is AiProject =>
              Boolean(p && typeof p.id === "string" && typeof p.path === "string")
          )
          .map((p) => {
            const remote = sanitizeRemoteSshConfig(p.remote);
            return {
              ...p,
              ...(remote ? { remote } : { remote: null }),
              folderId: p.folderId && folderIds.has(p.folderId) ? p.folderId : null,
            };
          })
      : [];
    const threads = Array.isArray(parsed.threads)
      ? parsed.threads
          .filter(
            (t): t is AiThread =>
              Boolean(
                t &&
                  typeof t.id === "string" &&
                  typeof t.projectId === "string" &&
                  Array.isArray(t.turns)
              )
          )
          .map((t) => ({
            ...t,
            queuedTasks: sanitizeQueuedTasks(t.queuedTasks),
          }))
      : [];
    const prefs: AiWorkbenchPrefs = {
      ...DEFAULT_WORKBENCH_PREFS,
      ...(parsed.prefs ?? {}),
      defaultProjectOutputDir:
        typeof parsed.prefs?.defaultProjectOutputDir === "string"
          ? parsed.prefs.defaultProjectOutputDir
          : DEFAULT_WORKBENCH_PREFS.defaultProjectOutputDir,
    };
    const validThreadIds = new Set(threads.map((t) => t.id));
    const activeThreadId =
      typeof parsed.activeThreadId === "string" &&
      validThreadIds.has(parsed.activeThreadId)
        ? parsed.activeThreadId
        : threads[0]?.id ?? null;

    const rawSplitRoot = sanitizeSplitNode(
      parsed.splitRoot,
      validThreadIds,
      activeThreadId
    );
    const splitRoot = rawSplitRoot ? collapseSplitTreeIfAllEmpty(rawSplitRoot) : null;
    const leafIds = splitRoot ? new Set(listLeafPanes(splitRoot).map((l) => l.id)) : null;
    const focusedPaneId =
      typeof parsed.focusedPaneId === "string" && leafIds?.has(parsed.focusedPaneId)
        ? parsed.focusedPaneId
        : splitRoot
          ? listLeafPanes(splitRoot)[0]?.id ?? null
          : null;

    const floatingChats: PersistedFloatingChat[] = Array.isArray(parsed.floatingChats)
      ? parsed.floatingChats
          .map((item): PersistedFloatingChat | null => {
            if (!item || typeof item !== "object") return null;
            const rec = item as unknown as Record<string, unknown>;
            if (typeof rec.id !== "string") return null;
            const rawIds: string[] = [];
            if (Array.isArray(rec.threadIds)) {
              for (const tid of rec.threadIds) {
                if (typeof tid === "string" && validThreadIds.has(tid) && !rawIds.includes(tid)) {
                  rawIds.push(tid);
                }
              }
            }
            if (
              typeof rec.threadId === "string" &&
              validThreadIds.has(rec.threadId) &&
              !rawIds.includes(rec.threadId)
            ) {
              rawIds.unshift(rec.threadId);
            }
            if (rawIds.length === 0) return null;
            const activeTid =
              typeof rec.threadId === "string" && rawIds.includes(rec.threadId)
                ? rec.threadId
                : rawIds[0];
            const rect = sanitizeFloatingRect(rec);
            if (!rect) return null;
            return {
              id: rec.id,
              threadId: activeTid,
              threadIds: rawIds,
              ...rect,
            };
          })
          .filter((x): x is PersistedFloatingChat => x !== null)
      : [];

    const inspectorFloatRect = sanitizeFloatingRect(parsed.inspectorFloatRect);

    return {
      version: 1,
      folders: sanitizedFolders,
      projects,
      threads,
      activeProjectId:
        typeof parsed.activeProjectId === "string"
          ? parsed.activeProjectId
          : projects[0]?.id ?? null,
      activeThreadId,
      prefs,
      splitRoot,
      focusedPaneId,
      floatingChats,
      inspectorFloating: Boolean(parsed.inspectorFloating),
      inspectorFloatRect,
    };
  } catch {
    return createEmptyWorkbenchState();
  }
}

/** Check whether `candidateParentId` is equal to `folderId` or nested inside `folderId`'s subtree. */
export function isDescendantFolder(
  folders: AiFolder[],
  candidateParentId: string | null,
  folderId: string
): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === folderId) return true;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const visited = new Set<string>();
  let cursor: string | null = candidateParentId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    if (cursor === folderId) return true;
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  return false;
}

/** Delete a folder while safely promoting its direct child folders & projects to its parent. */
export function deleteFolderPromotingChildren(
  state: AiWorkbenchPersistedState,
  folderId: string
): AiWorkbenchPersistedState {
  const target = state.folders.find((f) => f.id === folderId);
  if (!target) return state;
  const promotedParent = target.parentId ?? null;
  return {
    ...state,
    folders: state.folders
      .filter((f) => f.id !== folderId)
      .map((f) =>
        f.parentId === folderId ? { ...f, parentId: promotedParent } : f
      ),
    projects: state.projects.map((p) =>
      p.folderId === folderId ? { ...p, folderId: promotedParent } : p
    ),
  };
}

/** Count all projects recursively contained inside a folder subtree. */
export function countProjectsInFolderSubtree(
  folders: AiFolder[],
  projects: AiProject[],
  folderId: string
): number {
  const subtreeIds = new Set<string>([folderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.parentId && subtreeIds.has(f.parentId) && !subtreeIds.has(f.id)) {
        subtreeIds.add(f.id);
        changed = true;
      }
    }
  }
  return projects.filter((p) => p.folderId && subtreeIds.has(p.folderId)).length;
}

export interface FolderTreeOption {
  id: string;
  name: string;
  depth: number;
  pathLabel: string;
}

/** Build a flat hierarchy-ordered list of folders for parent-folder dropdown pickers. */
export function buildFolderTreeOptions(
  folders: AiFolder[]
): FolderTreeOption[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const childrenByParent = new Map<string | null, AiFolder[]>();
  for (const folder of folders) {
    const validParent =
      folder.parentId && folder.parentId !== folder.id && byId.has(folder.parentId)
        ? folder.parentId
        : null;
    const list = childrenByParent.get(validParent) ?? [];
    list.push(folder);
    childrenByParent.set(validParent, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  }

  const options: FolderTreeOption[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number, prefix: string[]) => {
    const list = childrenByParent.get(parentId) ?? [];
    for (const folder of list) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      const nextPrefix = [...prefix, folder.name];
      options.push({
        id: folder.id,
        name: folder.name,
        depth,
        pathLabel: nextPrefix.join(" / "),
      });
      walk(folder.id, depth + 1, nextPrefix);
    }
  };
  walk(null, 0, []);

  // Append any cycle-trapped folders defensively so none are silently lost
  for (const folder of folders) {
    if (visited.has(folder.id)) continue;
    visited.add(folder.id);
    options.push({
      id: folder.id,
      name: folder.name,
      depth: 0,
      pathLabel: folder.name,
    });
  }
  return options;
}

/** Format a human-readable location breadcrumb for a target parent folder id. */
export function getFolderBreadcrumbPath(
  folders: AiFolder[],
  folderId: string | null
): string {
  if (!folderId) return "根目录";
  const byId = new Map(folders.map((f) => [f.id, f]));
  const segments: string[] = [];
  const visited = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const folder = byId.get(cursor);
    if (!folder) break;
    segments.unshift(folder.name);
    cursor = folder.parentId;
  }
  return segments.length > 0 ? `根目录 / ${segments.join(" / ")}` : "根目录";
}

/** Check whether a sibling folder with the same name already exists under `parentId`. */
export function hasDuplicateSiblingFolder(
  folders: AiFolder[],
  parentId: string | null,
  candidateName: string
): boolean {
  const normalized = candidateName.trim().toLowerCase();
  if (!normalized) return false;
  return folders.some(
    (f) =>
      (f.parentId ?? null) === (parentId ?? null) &&
      f.name.trim().toLowerCase() === normalized
  );
}

const RECENT_ASSISTANT_TURNS_WITH_TOOL_DETAILS = 2;
const MAX_PERSISTED_THREADS = 120;
const MAX_PERSISTED_TURNS_PER_THREAD = 120;
const MAX_RECENT_TOOL_CALLS_WITH_DETAILS = 60;

function compactToolCallForPersistence(
  tc: AcpToolCallState,
  keepDetails: boolean
): AcpToolCallState {
  if (!keepDetails) {
    return {
      toolCallId: tc.toolCallId,
      name: tc.name,
      toolKind: tc.toolKind,
      status: tc.status,
      title: tc.title,
      ...(tc.path ? { path: tc.path } : {}),
    };
  }
  return {
    toolCallId: tc.toolCallId,
    name: tc.name,
    toolKind: tc.toolKind,
    status: tc.status,
    title: tc.title,
    ...(tc.path ? { path: tc.path } : {}),
    ...(tc.rawInput ? { rawInput: tc.rawInput.slice(0, 600) } : {}),
    ...(tc.outputText ? { outputText: tc.outputText.slice(0, 1000) } : {}),
    ...(tc.diff
      ? {
          diff: {
            path: tc.diff.path,
            old_text: tc.diff.old_text?.slice(0, 1200),
            new_text: tc.diff.new_text?.slice(0, 1200),
          },
        }
      : {}),
  };
}

/**
 * Compact a thread for disk persistence or IPC patch so historical tool payloads/diffs
 * never bloat `ai_workbench_state.json` into multi-megabyte snapshots.
 * Keeps full conversation text, thoughts (bounded), and detailed tool payloads for the
 * latest assistant turns, while preserving lightweight tool step summaries on older turns.
 */
export function compactThreadForPersistence(thread: AiThread): AiThread {
  const recentTurns =
    thread.turns.length > MAX_PERSISTED_TURNS_PER_THREAD
      ? thread.turns.slice(-MAX_PERSISTED_TURNS_PER_THREAD)
      : thread.turns;

  // Identify the last N assistant turns that keep bounded tool input/output/diff details
  const recentAssistantIndices = new Set<number>();
  for (
    let i = recentTurns.length - 1;
    i >= 0 && recentAssistantIndices.size < RECENT_ASSISTANT_TURNS_WITH_TOOL_DETAILS;
    i -= 1
  ) {
    if (recentTurns[i].role === "assistant") {
      recentAssistantIndices.add(i);
    }
  }

  const turns = recentTurns.map((turn, idx) => {
    const isRecentAssistant = recentAssistantIndices.has(idx);
    const maxThoughtLen = isRecentAssistant ? 6000 : 2500;
    const rawTools = turn.toolCalls;
    let compactedTools: AcpToolCallState[] | undefined;
    if (rawTools && rawTools.length > 0) {
      const detailCutoff = isRecentAssistant
        ? Math.max(0, rawTools.length - MAX_RECENT_TOOL_CALLS_WITH_DETAILS)
        : rawTools.length;
      compactedTools = rawTools.map((tc, tcIdx) =>
        compactToolCallForPersistence(tc, isRecentAssistant && tcIdx >= detailCutoff)
      );
    }
    return {
      ...turn,
      thought: turn.thought ? turn.thought.slice(0, maxThoughtLen) : undefined,
      images: turn.images
        ?.slice(0, 6)
        .map((img) => {
          const chosenUrl =
            img.dataUrl && img.dataUrl.length <= MAX_PERSISTED_IMAGE_DATA_URL_CHARS
              ? img.dataUrl
              : img.previewDataUrl &&
                  img.previewDataUrl.length <= MAX_PERSISTED_IMAGE_DATA_URL_CHARS
                ? img.previewDataUrl
                : "";
          return chosenUrl
            ? {
                id: img.id,
                name: img.name,
                mimeType: img.mimeType,
                dataUrl: chosenUrl,
              }
            : null;
        })
        .filter((img): img is NonNullable<typeof img> => img !== null),
      toolCalls: compactedTools,
    };
  });

  return {
    ...thread,
    turns,
  };
}

/** Trim oversized tool outputs before saving state to disk so load/save stays snappy. */
export function serializeWorkbenchStateForDisk(
  state: AiWorkbenchPersistedState
): string {
  const prunedThreads = state.threads
    .slice(0, MAX_PERSISTED_THREADS)
    .map(compactThreadForPersistence);

  return JSON.stringify({
    ...state,
    threads: prunedThreads,
  });
}

/**
 * Split streaming Markdown into top-level fence-aware blocks separated by blank lines.
 * All blocks before the final block are structurally closed, allowing callers to memoize
 * their parsed HTML and only re-parse the small active trailing block during streaming.
 */
export function splitMarkdownIntoStableBlocks(markdown: string): string[] {
  if (!markdown) return [];
  const lines = markdown.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trimStart();

    if (fenceChar === null) {
      const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (openMatch) {
        fenceChar = openMatch[1][0] as "`" | "~";
        fenceLen = openMatch[1].length;
      }
    } else {
      const closeRe = fenceChar === "`" ? /^`{3,}\s*$/ : /^~{3,}\s*$/;
      if (closeRe.test(trimmed) && trimmed.trim().length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
    }

    if (fenceChar === null && trimmed.length === 0) {
      if (current.length > 0) {
        blocks.push(current.join("\n"));
        current = [];
      }
    } else {
      current.push(line);
    }
  }

  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }

  return blocks;
}

export function deriveThreadTitle(prompt: string): string {
  const firstLine =
    prompt
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "新对话";
  const cleaned = firstLine.replace(/^[#>*`\-/\s]+/, "").trim();
  if (!cleaned) return "新对话";
  return cleaned.length > 36 ? `${cleaned.slice(0, 36)}…` : cleaned;
}

/**
 * Build an automatic memory + prior-turn continuity preamble injected ONLY on the
 * first turn of a freshly spawned CLI session (e.g. brand-new thread or after app restart).
 */
export function buildSessionContinuityPreamble(
  projectMemories: AiMemoryItem[] | undefined,
  priorTurns: AcpChatTurn[]
): string {
  const sections: string[] = [];

  const validMemories = (projectMemories ?? []).filter(
    (m) => m.content && m.content.trim().length > 0
  );
  if (validMemories.length > 0) {
    sections.push(
      [
        "[项目持久记忆（请在本次会话中始终遵守）]",
        ...validMemories.map((m, i) => `${i + 1}. ${m.content.trim()}`),
      ].join("\n")
    );
  }

  const nonEmptyPrior = priorTurns.filter((t) => t.content.trim().length > 0);
  if (nonEmptyPrior.length > 0) {
    const recent = nonEmptyPrior.slice(-8);
    const lines: string[] = [
      "[历史对话上下文恢复（软件重启后自动续接，供延续之前的工作）]",
    ];
    let budget = 7500;
    for (const turn of recent) {
      const roleLabel = turn.role === "user" ? "用户" : "助手";
      const snippet =
        turn.content.length > 1400
          ? `${turn.content.slice(0, 1400)}…(已节略)`
          : turn.content;
      if (budget <= 0) break;
      const entry = `- ${roleLabel}：${snippet}`;
      lines.push(entry.slice(0, budget));
      budget -= entry.length;
    }
    sections.push(lines.join("\n"));
  }

  return sections.join("\n\n");
}

/** Assemble user prompt together with explicit `@file` and `@当前笔记` context chips. */
export function buildWorkbenchPrompt(
  userPrompt: string,
  attachments: AiContextAttachment[],
  sessionPreamble?: string
): string {
  const trimmed = userPrompt.trim();
  const blocks: string[] = [];

  if (sessionPreamble && sessionPreamble.trim()) {
    blocks.push(sessionPreamble.trim());
  }

  const hasImages = attachments.some((a) => a.kind === "image");
  for (const att of attachments) {
    if (att.kind === "image") {
      continue;
    }
    if (att.kind === "vault_note") {
      blocks.push(
        [
          `[引用 DocRun 笔记: ${att.relPath}]`,
          att.content?.trim()
            ? `\`\`\`markdown\n${att.content.slice(0, 16000)}\n\`\`\``
            : "(笔记内容为空)",
        ].join("\n")
      );
    } else {
      blocks.push(
        [
          `[引用项目文件: ${att.relPath}]`,
          att.content !== undefined
            ? `\`\`\`\n${att.content.slice(0, 24000)}\n\`\`\``
            : "(请直接从工作区读取该文件)",
        ].join("\n")
      );
    }
  }

  const effectivePrompt =
    trimmed || (hasImages ? "请查看并分析附带的图片。" : "");
  if (blocks.length === 0) return effectivePrompt;
  return [...blocks, "", "[用户指令]", effectivePrompt].join("\n");
}

/** Detect an active `@query` or `/command` trigger right before the caret. */
export function detectComposerTrigger(
  text: string,
  caretPos: number
):
  | { type: "mention"; query: string; start: number; end: number }
  | { type: "slash"; query: string; start: number; end: number }
  | null {
  const before = text.slice(0, caretPos);
  // Slash command only at the very start of input (single token)
  const slashMatch = before.match(/^\/([a-zA-Z0-9_-]*)$/);
  if (slashMatch) {
    return {
      type: "slash",
      query: slashMatch[1].toLowerCase(),
      start: 0,
      end: caretPos,
    };
  }
  // @mention preceded by start-of-string or whitespace
  const mentionMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (mentionMatch) {
    const query = mentionMatch[1];
    const start = caretPos - query.length - 1;
    return {
      type: "mention",
      query,
      start,
      end: caretPos,
    };
  }
  return null;
}

export interface UnifiedDiffLine {
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  text: string;
  oldLine?: number;
  newLine?: number;
}

/** Parse a standard Git Unified Diff into structured line objects with old/new line numbers. */
export function parseUnifiedDiff(raw: string): UnifiedDiffLine[] {
  if (!raw) return [];
  const out: UnifiedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;

  for (const line of raw.split(/\r?\n/)) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode")
    ) {
      out.push({ kind: "meta", text: line });
      continue;
    }
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldNum = parseInt(hunk[1], 10);
      newNum = parseInt(hunk[2], 10);
      out.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      out.push({ kind: "add", text: line.slice(1), newLine: newNum });
      newNum += 1;
      continue;
    }
    if (line.startsWith("-")) {
      out.push({ kind: "del", text: line.slice(1), oldLine: oldNum });
      oldNum += 1;
      continue;
    }
    if (line.startsWith(" ")) {
      out.push({
        kind: "ctx",
        text: line.slice(1),
        oldLine: oldNum,
        newLine: newNum,
      });
      oldNum += 1;
      newNum += 1;
      continue;
    }
    if (line.length > 0) {
      out.push({ kind: "meta", text: line });
    }
  }
  return out;
}

export type WorkbenchSplitDirection = "horizontal" | "vertical";

export type WorkbenchSplitNode =
  | {
      type: "leaf";
      id: string;
      threadId: string | null;
    }
  | {
      type: "split";
      id: string;
      direction: WorkbenchSplitDirection;
      /** Fraction [0.2, 0.8] allocated to `first`. */
      ratio: number;
      first: WorkbenchSplitNode;
      second: WorkbenchSplitNode;
    };

export function listLeafPanes(
  node: WorkbenchSplitNode
): Array<{ id: string; threadId: string | null }> {
  if (node.type === "leaf") {
    return [{ id: node.id, threadId: node.threadId }];
  }
  return [...listLeafPanes(node.first), ...listLeafPanes(node.second)];
}

export function splitPaneInTree(
  node: WorkbenchSplitNode,
  targetPaneId: string,
  direction: WorkbenchSplitDirection,
  splitId: string,
  newPaneId: string,
  newThreadId: string | null
): WorkbenchSplitNode {
  if (node.type === "leaf") {
    if (node.id !== targetPaneId) return node;
    return {
      type: "split",
      id: splitId,
      direction,
      ratio: 0.5,
      first: node,
      second: {
        type: "leaf",
        id: newPaneId,
        threadId: newThreadId,
      },
    };
  }
  return {
    ...node,
    first: splitPaneInTree(
      node.first,
      targetPaneId,
      direction,
      splitId,
      newPaneId,
      newThreadId
    ),
    second: splitPaneInTree(
      node.second,
      targetPaneId,
      direction,
      splitId,
      newPaneId,
      newThreadId
    ),
  };
}

export function closePaneInTree(
  node: WorkbenchSplitNode,
  targetPaneId: string
): WorkbenchSplitNode | null {
  if (node.type === "leaf") {
    return node.id === targetPaneId ? null : node;
  }
  const nextFirst = closePaneInTree(node.first, targetPaneId);
  const nextSecond = closePaneInTree(node.second, targetPaneId);
  if (!nextFirst && !nextSecond) return null;
  if (!nextFirst) return nextSecond;
  if (!nextSecond) return nextFirst;
  return { ...node, first: nextFirst, second: nextSecond };
}

export function setPaneThreadInTree(
  node: WorkbenchSplitNode,
  targetPaneId: string,
  threadId: string | null
): WorkbenchSplitNode {
  if (node.type === "leaf") {
    return node.id === targetPaneId ? { ...node, threadId } : node;
  }
  return {
    ...node,
    first: setPaneThreadInTree(node.first, targetPaneId, threadId),
    second: setPaneThreadInTree(node.second, targetPaneId, threadId),
  };
}

/**
 * When every chat pane in the main workbench has been popped out (or emptied),
 * discard the previous split layout and collapse back to a single full pane.
 * If at least one pane still displays a thread, preserve the split layout.
 */
export function collapseSplitTreeIfAllEmpty(
  node: WorkbenchSplitNode
): WorkbenchSplitNode {
  if (node.type === "leaf") return node;
  const leaves = listLeafPanes(node);
  if (leaves.some((leaf) => Boolean(leaf.threadId))) {
    return node;
  }
  return {
    type: "leaf",
    id: "pane_main",
    threadId: null,
  };
}

export interface WorkbenchLeafLayout {
  id: string;
  threadId: string | null;
  width: number;
  height: number;
}

export function listLeafPaneLayouts(
  node: WorkbenchSplitNode,
  width = 1,
  height = 1
): WorkbenchLeafLayout[] {
  if (node.type === "leaf") {
    return [{ id: node.id, threadId: node.threadId, width, height }];
  }
  const ratio = Math.max(0.2, Math.min(0.8, node.ratio));
  if (node.direction === "horizontal") {
    return [
      ...listLeafPaneLayouts(node.first, width * ratio, height),
      ...listLeafPaneLayouts(node.second, width * (1 - ratio), height),
    ];
  }
  return [
    ...listLeafPaneLayouts(node.first, width, height * ratio),
    ...listLeafPaneLayouts(node.second, width, height * (1 - ratio)),
  ];
}

/**
 * Dock a thread back into the main workbench split tree.
 * If all panes in the main workbench were popped out/empty, collapse first so
 * the docked thread occupies the full single pane instead of a leftover split slot.
 * When splitting an occupied layout, always pick the largest-area pane and split
 * along its longer axis so repeated docking forms balanced grids (1x1 -> 2x1 -> 2x2)
 * instead of degenerate 1x4 strips.
 */
export function dockThreadIntoSplitTree(
  node: WorkbenchSplitNode,
  _focusedPaneId: string,
  threadId: string,
  splitId: string,
  newPaneId: string
): { root: WorkbenchSplitNode; focusedPaneId: string } {
  const normalized = collapseSplitTreeIfAllEmpty(node);
  const leaves = listLeafPaneLayouts(normalized);
  const existing = leaves.find((l) => l.threadId === threadId);
  if (existing) {
    return { root: normalized, focusedPaneId: existing.id };
  }
  const emptyLeaf = leaves.find((l) => !l.threadId);
  if (emptyLeaf) {
    return {
      root: setPaneThreadInTree(normalized, emptyLeaf.id, threadId),
      focusedPaneId: emptyLeaf.id,
    };
  }
  let best = leaves[0];
  let bestArea = best.width * best.height;
  for (let i = 1; i < leaves.length; i += 1) {
    const candidate = leaves[i];
    const area = candidate.width * candidate.height;
    if (area > bestArea + 1e-6) {
      best = candidate;
      bestArea = area;
    }
  }
  const direction: WorkbenchSplitDirection =
    best.width + 1e-6 >= best.height ? "horizontal" : "vertical";
  return {
    root: splitPaneInTree(
      normalized,
      best.id,
      direction,
      splitId,
      newPaneId,
      threadId
    ),
    focusedPaneId: newPaneId,
  };
}

export function enqueueTaskForThread(
  tasks: QueuedWorkbenchTask[] | undefined,
  task: QueuedWorkbenchTask
): QueuedWorkbenchTask[] {
  return [...(tasks ?? []), task];
}

export function dequeueTaskForThread(
  tasks: QueuedWorkbenchTask[] | undefined
): { next: QueuedWorkbenchTask | null; rest: QueuedWorkbenchTask[] } {
  if (!tasks || tasks.length === 0) {
    return { next: null, rest: [] };
  }
  const [next, ...rest] = tasks;
  return { next, rest };
}

export function removeQueuedTaskById(
  tasks: QueuedWorkbenchTask[] | undefined,
  taskId: string | null | undefined
): QueuedWorkbenchTask[] | undefined {
  if (!tasks || tasks.length === 0) return undefined;
  if (!taskId) return tasks;
  const filtered = tasks.filter((t) => t.id !== taskId);
  return filtered.length > 0 ? filtered : undefined;
}

export function moveQueuedTaskUp(
  tasks: QueuedWorkbenchTask[] | undefined,
  taskId: string
): QueuedWorkbenchTask[] {
  if (!tasks || tasks.length <= 1) return tasks ?? [];
  const idx = tasks.findIndex((t) => t.id === taskId);
  if (idx <= 0) return tasks;
  const copy = [...tasks];
  const [picked] = copy.splice(idx, 1);
  copy.splice(idx - 1, 0, picked);
  return copy;
}

export function shouldAutoContinueQueuedTasks(
  stopReason: string | null | undefined,
  error: string | null | undefined,
  wasManuallyStopped: boolean
): boolean {
  if (wasManuallyStopped) return false;
  if (error && error.trim().length > 0) return false;
  const normalized = (stopReason ?? "").trim().toLowerCase();
  if (normalized === "cancelled" || normalized === "canceled" || normalized === "error") {
    return false;
  }
  return true;
}

export function updateSplitRatioInTree(
  node: WorkbenchSplitNode,
  splitId: string,
  ratio: number
): WorkbenchSplitNode {
  if (node.type === "leaf") return node;
  const clamped = Math.max(0.2, Math.min(0.8, ratio));
  if (node.id === splitId) {
    return { ...node, ratio: clamped };
  }
  return {
    ...node,
    first: updateSplitRatioInTree(node.first, splitId, clamped),
    second: updateSplitRatioInTree(node.second, splitId, clamped),
  };
}

export function replaceDeletedThreadInTree(
  node: WorkbenchSplitNode,
  deletedThreadId: string,
  fallbackThreadId: string | null
): WorkbenchSplitNode {
  if (node.type === "leaf") {
    return node.threadId === deletedThreadId
      ? { ...node, threadId: fallbackThreadId }
      : node;
  }
  return {
    ...node,
    first: replaceDeletedThreadInTree(
      node.first,
      deletedThreadId,
      fallbackThreadId
    ),
    second: replaceDeletedThreadInTree(
      node.second,
      deletedThreadId,
      fallbackThreadId
    ),
  };
}

/**
 * Fork a new independent conversation branch from `source` so splitting right/down
 * inherits full conversation history & context while diverging cleanly on its own CLI session.
 */
export function createForkedBranchThread(
  source: AiThread,
  existingThreads: AiThread[],
  newId: string,
  now = Date.now()
): AiThread {
  const baseTitle = source.title.replace(/\s*·\s*分支\s*\d+\s*$/, "").trim() || source.title;
  const branchPrefix = `${baseTitle} · 分支 `;
  let maxBranchNum = 0;
  for (const t of existingThreads) {
    if (t.projectId !== source.projectId) continue;
    if (t.title.startsWith(branchPrefix)) {
      const n = Number.parseInt(t.title.slice(branchPrefix.length).trim(), 10);
      if (Number.isFinite(n) && n > maxBranchNum) {
        maxBranchNum = n;
      }
    }
  }
  const branchNum = maxBranchNum + 1;

  const clonedTurns: AcpChatTurn[] = source.turns.map((turn, idx) => ({
    ...turn,
    id: `${newId}_t${idx}`,
    thought: turn.thought ? turn.thought.slice(0, 2500) : undefined,
    images: turn.images ? turn.images.map((img) => ({ ...img })) : undefined,
    // Keep lightweight tool step summaries on forked history instead of duplicating megabytes of raw diffs/outputs
    toolCalls: turn.toolCalls
      ? turn.toolCalls.map((tc) => compactToolCallForPersistence(tc, false))
      : undefined,
  }));

  return {
    id: newId,
    projectId: source.projectId,
    title: `${baseTitle} · 分支 ${branchNum}`,
    titleCustomized: true,
    forkedFromThreadId: source.id,
    provider: source.provider,
    sandbox: source.sandbox,
    autoApprove: source.autoApprove,
    preferredModeId: source.preferredModeId,
    worktree: null,
    turns: clonedTurns,
    usage: source.usage ? { ...source.usage } : null,
    createdAt: now,
    updatedAt: now,
    pinned: false,
  };
}

/** Collect all tool calls across a thread's assistant turns for the Activity Inspector. */
export function collectThreadToolCalls(turns: AcpChatTurn[]): AcpToolCallState[] {
  const list: AcpToolCallState[] = [];
  for (const turn of turns) {
    if (turn.toolCalls && turn.toolCalls.length > 0) {
      list.push(...turn.toolCalls);
    }
  }
  return list;
}

/** Return the normalized, deduplicated tab list for a floating chat window. */
export function getFloatingWindowThreadIds(win: PersistedFloatingChat): string[] {
  const list: string[] = [];
  if (Array.isArray(win.threadIds)) {
    for (const tid of win.threadIds) {
      if (tid && !list.includes(tid)) list.push(tid);
    }
  }
  if (win.threadId && !list.includes(win.threadId)) {
    list.unshift(win.threadId);
  }
  return list;
}

/** Hit-test the topmost floating chat window (excluding `excludeWinId`) under `(clientX, clientY)`. */
export function findMergeTargetFloatingWindow(
  windows: PersistedFloatingChat[],
  excludeWinId: string,
  clientX: number,
  clientY: number
): string | null {
  let bestId: string | null = null;
  let bestZ = -Infinity;
  for (const w of windows) {
    if (w.id === excludeWinId) continue;
    const width = w.minimized ? 280 : w.width;
    const height = w.minimized ? 44 : w.height;
    if (
      clientX >= w.x &&
      clientX <= w.x + width &&
      clientY >= w.y &&
      clientY <= w.y + height
    ) {
      if (w.zIndex > bestZ) {
        bestZ = w.zIndex;
        bestId = w.id;
      }
    }
  }
  return bestId;
}

/** Merge all tabs from `sourceWinId` into `targetWinId` (classic QQ multi-chat merge). */
export function mergeFloatingChatWindows(
  windows: PersistedFloatingChat[],
  sourceWinId: string,
  targetWinId: string,
  nextZ: number
): PersistedFloatingChat[] {
  if (sourceWinId === targetWinId) return windows;
  const source = windows.find((w) => w.id === sourceWinId);
  const target = windows.find((w) => w.id === targetWinId);
  if (!source || !target) return windows;

  const targetTabs = getFloatingWindowThreadIds(target);
  const sourceTabs = getFloatingWindowThreadIds(source);
  const mergedTabs = [...targetTabs];
  for (const tid of sourceTabs) {
    if (!mergedTabs.includes(tid)) mergedTabs.push(tid);
  }

  // Give merged QQ multi-tab window enough width for the left vertical session bar
  const expandedWidth =
    targetTabs.length === 1 && mergedTabs.length > 1
      ? Math.max(target.width, 660)
      : target.width;

  return windows
    .filter((w) => w.id !== sourceWinId)
    .map((w) =>
      w.id === targetWinId
        ? {
            ...w,
            threadId: source.threadId,
            threadIds: mergedTabs,
            width: expandedWidth,
            minimized: false,
            zIndex: nextZ,
          }
        : w
    );
}

/** Remove one tab from a floating window (closing the window if no tabs remain). */
export function removeThreadFromFloatingWindow(
  windows: PersistedFloatingChat[],
  winId: string,
  threadId: string
): PersistedFloatingChat[] {
  const out: PersistedFloatingChat[] = [];
  for (const w of windows) {
    if (w.id !== winId) {
      out.push(w);
      continue;
    }
    const tabs = getFloatingWindowThreadIds(w);
    const idx = tabs.indexOf(threadId);
    if (idx === -1) {
      out.push(w);
      continue;
    }
    const nextTabs = tabs.filter((t) => t !== threadId);
    if (nextTabs.length === 0) continue;
    const nextActive =
      w.threadId === threadId
        ? nextTabs[Math.min(idx, nextTabs.length - 1)]
        : w.threadId;
    out.push({
      ...w,
      threadId: nextActive,
      threadIds: nextTabs,
    });
  }
  return out;
}

/** Tear a single tab out of a merged floating window into a new independent floating window. */
export function detachThreadFromFloatingWindow(
  windows: PersistedFloatingChat[],
  sourceWinId: string,
  threadId: string,
  newWinId: string,
  pos: { x: number; y: number },
  nextZ: number
): PersistedFloatingChat[] {
  const source = windows.find((w) => w.id === sourceWinId);
  if (!source) return windows;
  const sourceTabs = getFloatingWindowThreadIds(source);
  if (sourceTabs.length <= 1 || !sourceTabs.includes(threadId)) {
    return windows;
  }
  const withoutTab = removeThreadFromFloatingWindow(windows, sourceWinId, threadId);
  const detached: PersistedFloatingChat = {
    id: newWinId,
    threadId,
    threadIds: [threadId],
    x: pos.x,
    y: pos.y,
    width: Math.min(560, Math.max(460, source.width - 140)),
    height: source.height,
    zIndex: nextZ,
    minimized: false,
  };
  return [...withoutTab, detached];
}

/** Move a single tab from `sourceWinId` into another floating window `targetWinId`. */
export function moveThreadBetweenFloatingWindows(
  windows: PersistedFloatingChat[],
  sourceWinId: string,
  threadId: string,
  targetWinId: string,
  nextZ: number
): PersistedFloatingChat[] {
  if (sourceWinId === targetWinId) return windows;
  const source = windows.find((w) => w.id === sourceWinId);
  const target = windows.find((w) => w.id === targetWinId);
  if (!source || !target) return windows;
  const sourceTabs = getFloatingWindowThreadIds(source);
  if (!sourceTabs.includes(threadId)) return windows;

  const afterRemove = removeThreadFromFloatingWindow(windows, sourceWinId, threadId);
  return afterRemove.map((w) => {
    if (w.id !== targetWinId) return w;
    const prevTabs = getFloatingWindowThreadIds(w);
    const nextTabs = prevTabs.includes(threadId)
      ? prevTabs
      : [...prevTabs, threadId];
    const expandedWidth =
      prevTabs.length === 1 && nextTabs.length > 1
        ? Math.max(w.width, 660)
        : w.width;
    return {
      ...w,
      threadId,
      threadIds: nextTabs,
      width: expandedWidth,
      minimized: false,
      zIndex: nextZ,
    };
  });
}

/** Remove deleted threads across all floating windows, dropping empty windows automatically. */
export function removeThreadsFromAllFloatingWindows(
  windows: PersistedFloatingChat[],
  deletedThreadIds: Set<string>
): PersistedFloatingChat[] {
  const out: PersistedFloatingChat[] = [];
  for (const w of windows) {
    const remaining = getFloatingWindowThreadIds(w).filter(
      (tid) => !deletedThreadIds.has(tid)
    );
    if (remaining.length === 0) continue;
    const nextActive = remaining.includes(w.threadId) ? w.threadId : remaining[0];
    out.push({
      ...w,
      threadId: nextActive,
      threadIds: remaining,
    });
  }
  return out;
}

/** Whether a provider has a live local CLI adapter ready to auto-connect on initialization. */
export function isProviderAutoConnectable(
  provider: AgentProviderKind,
  customAcpBinary?: string
): boolean {
  if (provider === "antigravity") return true;
  if (provider === "custom_acp") {
    return Boolean(customAcpBinary?.trim());
  }
  return false;
}

/** Stable deduplication key for auto-connect attempts on a given thread configuration. */
export function buildThreadAutoConnectKey(
  thread: AiThread,
  cwd: string,
  defaultAutoApprove: boolean,
  customAcpBinary?: string,
  remote?: RemoteSshConfig | null
): string {
  const effectiveAutoApprove = thread.autoApprove ?? defaultAutoApprove;
  return [
    thread.id,
    cwd,
    buildRemoteSshKey(remote),
    thread.provider,
    thread.sandbox ? "1" : "0",
    effectiveAutoApprove ? "1" : "0",
    thread.preferredModeId ?? "default",
    customAcpBinary?.trim() ?? "",
  ].join("|");
}

/** Pick the primary persisted thread to pre-warm on desktop app initialization. */
export function pickStartupPrewarmThread(
  state: AiWorkbenchPersistedState
): { thread: AiThread; project: AiProject; cwd: string } | null {
  const candidateIds: string[] = [];
  if (state.splitRoot) {
    for (const leaf of listLeafPanes(state.splitRoot)) {
      if (leaf.threadId && !candidateIds.includes(leaf.threadId)) {
        candidateIds.push(leaf.threadId);
      }
    }
  }
  if (state.activeThreadId && !candidateIds.includes(state.activeThreadId)) {
    candidateIds.push(state.activeThreadId);
  }
  for (const tid of candidateIds) {
    const thread = state.threads.find((t) => t.id === tid);
    if (!thread) continue;
    if (!isProviderAutoConnectable(thread.provider, state.prefs.customAcpBinary)) {
      continue;
    }
    const project = state.projects.find((p) => p.id === thread.projectId);
    if (!project) continue;
    const cwd = thread.worktree?.path ?? project.path;
    if (!cwd) continue;
    return { thread, project, cwd };
  }
  return null;
}

function mergeRicherAssistantTurn(
  diskTurn: AcpChatTurn,
  liveTurn: AcpChatTurn
): AcpChatTurn {
  const diskTools = diskTurn.toolCalls ?? [];
  const liveTools = liveTurn.toolCalls ?? [];
  let mergedTools = diskTools;
  if (liveTools.length > diskTools.length) {
    mergedTools = liveTools;
  } else if (liveTools.length === diskTools.length && liveTools.length > 0) {
    mergedTools = liveTools.map((lt, idx) => {
      const dt = diskTools[idx];
      if (!dt || dt.toolCallId !== lt.toolCallId) return lt;
      const liveDone =
        lt.status === "completed" ||
        lt.status === "done" ||
        lt.status === "failed" ||
        lt.status === "error";
      const diskDone =
        dt.status === "completed" ||
        dt.status === "done" ||
        dt.status === "failed" ||
        dt.status === "error";
      return {
        ...dt,
        ...lt,
        status: liveDone || !diskDone ? lt.status : dt.status,
        outputText:
          (lt.outputText?.length ?? 0) >= (dt.outputText?.length ?? 0)
            ? lt.outputText
            : dt.outputText,
        diff: lt.diff ?? dt.diff,
      };
    });
  }

  return {
    ...diskTurn,
    content:
      liveTurn.content.length >= diskTurn.content.length
        ? liveTurn.content
        : diskTurn.content,
    thought:
      (liveTurn.thought?.length ?? 0) >= (diskTurn.thought?.length ?? 0)
        ? liveTurn.thought
        : diskTurn.thought,
    toolCalls: mergedTools,
  };
}

/**
 * Merge persisted threads reloaded from disk with in-memory streaming threads so cross-window
 * `state-changed` reloads never clobber live chunks/thoughts/tool calls.
 */
export function mergeThreadsPreservingLiveTurns(
  prevThreads: AiThread[],
  diskThreads: AiThread[],
  activeTurnIdsByThread: Record<string, string | null | undefined>,
  streamingThreadIds: Set<string>
): AiThread[] {
  const prevById = new Map(prevThreads.map((t) => [t.id, t]));
  return diskThreads.map((diskThread) => {
    const prevThread = prevById.get(diskThread.id);
    if (!prevThread) return diskThread;

    const isStreaming = streamingThreadIds.has(diskThread.id);
    const activeTurnId = activeTurnIdsByThread[diskThread.id] ?? null;
    if (!isStreaming && !activeTurnId) return diskThread;

    const prevTarget = activeTurnId
      ? prevThread.turns.find((t) => t.id === activeTurnId)
      : prevThread.turns[prevThread.turns.length - 1]?.role === "assistant"
        ? prevThread.turns[prevThread.turns.length - 1]
        : undefined;
    if (!prevTarget) return diskThread;

    if (diskThread.turns.some((t) => t.id === prevTarget.id)) {
      return {
        ...diskThread,
        turns: diskThread.turns.map((dt) =>
          dt.id === prevTarget.id ? mergeRicherAssistantTurn(dt, prevTarget) : dt
        ),
        updatedAt: Math.max(diskThread.updatedAt, prevThread.updatedAt),
      };
    }

    if (isStreaming && prevThread.turns.length > diskThread.turns.length) {
      return {
        ...diskThread,
        turns: prevThread.turns,
        updatedAt: Math.max(diskThread.updatedAt, prevThread.updatedAt),
      };
    }

    return diskThread;
  });
}

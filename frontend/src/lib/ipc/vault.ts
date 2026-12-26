import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { NoteEntry, VaultSnapshot } from "./sharedTypes";
import {
  androidOpenAttachment,
  buildMockSnapshot,
  companionApiFetch,
  getAndroidNativeBridge,
  getCompanionClientConfig,
  isTauriRuntime,
  MOCK_NOTES,
  uint8ToBase64,
} from "./transport";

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

export interface SyncConflictPair {
  conflict_rel_path: string;
  original_rel_path: string;
  conflict_modified_unix: number;
  original_exists: boolean;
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

export interface SavedAttachmentInfo {
  rel_path: string;
  file_name: string;
  size_bytes: number;
  mime_type: string;
  is_image: boolean;
}

export interface VaultAttachmentMeta {
  rel_path: string;
  abs_path: string;
  file_name: string;
  size_bytes: number;
  mime_type: string;
  is_image: boolean;
  exists: boolean;
}

export async function saveVaultAttachment(
  fileName: string,
  bytes: Uint8Array
): Promise<SavedAttachmentInfo> {
  if (!isTauriRuntime()) {
    const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
    const isImg = [
      "png",
      "jpg",
      "jpeg",
      "gif",
      "webp",
      "avif",
      "svg",
      "bmp",
    ].includes(ext);
    return {
      rel_path: `assets/${fileName}`,
      file_name: fileName,
      size_bytes: bytes.byteLength,
      mime_type: isImg
        ? `image/${ext === "jpg" ? "jpeg" : ext}`
        : "application/octet-stream",
      is_image: isImg,
    };
  }
  return invoke<SavedAttachmentInfo>("vault_save_attachment", {
    fileName,
    bytesBase64: uint8ToBase64(bytes),
  });
}

export async function saveVaultAttachmentBase64(
  fileName: string,
  bytesBase64: string
): Promise<SavedAttachmentInfo> {
  if (!isTauriRuntime()) {
    const approxBytes = Math.floor((bytesBase64.length * 3) / 4);
    const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
    const isImg = [
      "png",
      "jpg",
      "jpeg",
      "gif",
      "webp",
      "avif",
      "svg",
      "bmp",
    ].includes(ext);
    return {
      rel_path: `assets/${fileName}`,
      file_name: fileName,
      size_bytes: approxBytes,
      mime_type: isImg
        ? `image/${ext === "jpg" ? "jpeg" : ext}`
        : "application/octet-stream",
      is_image: isImg,
    };
  }
  return invoke<SavedAttachmentInfo>("vault_save_attachment", {
    fileName,
    bytesBase64,
  });
}

export async function saveVaultAttachmentFromPath(
  sourcePath: string,
  overrideName?: string
): Promise<SavedAttachmentInfo> {
  return invoke<SavedAttachmentInfo>("vault_save_attachment_from_path", {
    sourcePath,
    overrideName: overrideName ?? null,
  });
}

export async function inspectVaultAttachment(
  relPath: string
): Promise<VaultAttachmentMeta | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<VaultAttachmentMeta>("vault_inspect_attachment", {
      relPath,
    });
  } catch {
    return null;
  }
}

export async function openVaultAttachment(
  relPath: string,
  options?: { revealInFolder?: boolean; shareOnly?: boolean }
): Promise<VaultAttachmentMeta> {
  if (!isTauriRuntime()) {
    throw new Error("当前预览模式不支持打开本地附件");
  }
  const meta = await invoke<VaultAttachmentMeta>("vault_open_attachment", {
    relPath,
    revealInFolder: Boolean(options?.revealInFolder),
  });
  if (getAndroidNativeBridge()?.openAttachment) {
    const ok = androidOpenAttachment(
      meta.abs_path,
      meta.mime_type,
      Boolean(options?.shareOnly)
    );
    if (!ok) {
      throw new Error("未能调起系统应用处理该附件");
    }
  }
  return meta;
}

export async function pickDesktopAttachments(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  const selected = await openDialog({
    multiple: true,
    directory: false,
    title: "选择要添加到笔记的附件",
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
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

export async function loadVaultAssetDataUrl(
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
              : ext === "bmp"
                ? "image/bmp"
                : ext === "ico"
                  ? "image/x-icon"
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
      return `data:${mime};base64,${uint8ToBase64(new Uint8Array(raw))}`;
    } catch {
      return null;
    }
  }
  try {
    const raw = await invoke<ArrayBuffer>("vault_read_asset_bytes", { relPath });
    return `data:${mime};base64,${uint8ToBase64(new Uint8Array(raw))}`;
  } catch {
    return null;
  }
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

export async function vaultListSyncConflicts(): Promise<SyncConflictPair[]> {
  if (!isTauriRuntime()) return [];
  return invoke<SyncConflictPair[]>("vault_list_sync_conflicts");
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

const SRS_FALLBACK_KEY = "docrun_srs_cards_v1";

export async function vaultReadSrsState(): Promise<string | null> {
  if (!isTauriRuntime()) {
    try {
      return typeof localStorage !== "undefined"
        ? localStorage.getItem(SRS_FALLBACK_KEY)
        : null;
    } catch {
      return null;
    }
  }
  return invoke<string | null>("vault_read_srs_state");
}

export async function vaultWriteSrsState(jsonContent: string): Promise<void> {
  if (!isTauriRuntime()) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(SRS_FALLBACK_KEY, jsonContent);
      }
    } catch {
      // ignore
    }
    return;
  }
  await invoke("vault_write_srs_state", { jsonContent });
}

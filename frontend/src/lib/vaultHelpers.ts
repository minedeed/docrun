import type { NoteEntry } from "./ipc";
import type { VaultNoteOption } from "../components/MarkdownEditor";

export type MobileTab = "files" | "editor" | "books" | "rss";

const EXTERNAL_NOTE_PREFIX = "external:";

export function formatRssRelativeTime(unixSec: number): string {
  if (!unixSec) return "";
  const diff = Math.floor(Date.now() / 1000) - unixSec;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  try {
    const d = new Date(unixSec * 1000);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  } catch {
    return "";
  }
}

export function isExternalNotePath(path: string | null | undefined): boolean {
  return Boolean(path && path.startsWith(EXTERNAL_NOTE_PREFIX));
}

export function toExternalNoteKey(absPath: string): string {
  return `${EXTERNAL_NOTE_PREFIX}${absPath}`;
}

export function unwrapExternalNotePath(path: string): string {
  return path.startsWith(EXTERNAL_NOTE_PREFIX)
    ? path.slice(EXTERNAL_NOTE_PREFIX.length)
    : path;
}

export function getNoteDisplayName(noteKey: string): string {
  const raw = unwrapExternalNotePath(noteKey);
  return raw.split(/[\\/]/).pop()?.replace(/\.(md|markdown)$/i, "") || raw;
}

export function resolveVaultRelPathIfInside(
  absPath: string,
  vaultRoot: string | null | undefined
): string | null {
  if (!vaultRoot) return null;
  const normFile = absPath.replace(/\\/g, "/");
  const normRoot = vaultRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normFile.startsWith(`${normRoot}/`)) {
    return normFile.slice(normRoot.length + 1);
  }
  return null;
}

export function isEbookExt(nameOrPath: string): boolean {
  return /\.(epub|azw3|mobi|kf8|azw|cbz|pdf)$/i.test(nameOrPath);
}

export function isMarkdownLikeExt(nameOrPath: string): boolean {
  return /\.(md|markdown|txt)$/i.test(nameOrPath);
}

export function findFirstNote(entries: NoteEntry[]): string | null {
  for (const e of entries) {
    if (!e.is_dir) return e.rel_path;
    const nested = findFirstNote(e.children);
    if (nested) return nested;
  }
  return null;
}

export function flattenNotes(entries: NoteEntry[]): VaultNoteOption[] {
  const out: VaultNoteOption[] = [];
  const walk = (list: NoteEntry[]) => {
    for (const e of list) {
      if (e.is_dir) {
        walk(e.children);
      } else {
        out.push({ relPath: e.rel_path, title: e.title });
      }
    }
  };
  walk(entries);
  return out;
}

export function filterTreeBySet(
  entries: NoteEntry[],
  allowed: Set<string>
): NoteEntry[] {
  const result: NoteEntry[] = [];
  for (const e of entries) {
    if (e.is_dir) {
      const children = filterTreeBySet(e.children, allowed);
      if (children.length > 0) {
        result.push({ ...e, children });
      }
    } else if (allowed.has(e.rel_path)) {
      result.push(e);
    }
  }
  return result;
}

export function formatTodayDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

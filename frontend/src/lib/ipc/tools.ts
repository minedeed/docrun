import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { isMobilePlatform, isTauriRuntime } from "./transport";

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

export type PickedLocalMarkdown =
  | { mode: "path"; path: string }
  | { mode: "content"; fileName: string; content: string };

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

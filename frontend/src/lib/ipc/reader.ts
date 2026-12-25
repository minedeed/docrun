import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { WebviewFetchResult } from "./sharedTypes";
import {
  companionApiFetch,
  getAndroidNativeBridge,
  getCompanionClientConfig,
  isMobilePlatform,
  isTauriRuntime,
  pendingAndroidReaderCalls,
  uint8ToBase64,
} from "./transport";

export interface FetchedPage {
  final_url: string;
  html: string;
  content_type?: string | null;
  status_code?: number;
  frame_blocked?: boolean;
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

export interface EbookImportResponse {
  format: string;
  title: string;
  author: string | null;
  chapter_count: number;
  article: LoadedArticle;
  saved_note_rel_path: string | null;
}

export interface LocalizedImagesResult {
  saved: Record<string, string>;
  failed: number;
}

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

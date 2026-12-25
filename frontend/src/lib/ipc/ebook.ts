import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  companionApiFetch,
  getCompanionClientConfig,
  isMobilePlatform,
  isTauriRuntime,
  uint8ToBase64,
} from "./transport";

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

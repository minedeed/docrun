/**
 * Vault attachment & mobile photo processing helpers.
 * Keeps on-disk Markdown 100% standard (`![alt](assets/...)` for images,
 * `[📎 filename.pdf](assets/...)` for non-image attachments).
 */

export const LARGE_ATTACHMENT_WARN_BYTES = 20 * 1024 * 1024; // 20 MB

export type AttachmentCategory =
  | "pdf"
  | "doc"
  | "sheet"
  | "slide"
  | "archive"
  | "audio"
  | "video"
  | "code"
  | "ebook"
  | "file";

const IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "svg",
  "bmp",
  "ico",
  "heic",
  "heif",
]);

export function safeDecodeHref(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

export function getFileExtension(nameOrPath: string): string {
  const clean = safeDecodeHref(nameOrPath).split(/[?#]/)[0].trim();
  const base = clean.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function isImageFileName(nameOrPath: string): boolean {
  return IMAGE_EXTS.has(getFileExtension(nameOrPath));
}

/**
 * Returns true if a Markdown link `href` points to a local Vault attachment under `assets/`
 * (excluding external URLs, wikilinks, reader backlinks, anchors, and data URIs).
 */
export function isVaultAttachmentHref(href: string): boolean {
  const raw = href.trim();
  if (!raw) return false;
  if (
    raw.startsWith("#") ||
    raw.startsWith("http://") ||
    raw.startsWith("https://") ||
    raw.startsWith("mailto:") ||
    raw.startsWith("data:") ||
    raw.startsWith("blob:") ||
    raw.startsWith("wikilink://") ||
    raw.startsWith("docrun-reader://")
  ) {
    return false;
  }
  const normalized = safeDecodeHref(raw)
    .replace(/\\/g, "/")
    .replace(/^(?:\.\.?\/)+/, "");
  return normalized.startsWith("assets/") && normalized.length > "assets/".length;
}

export function normalizeVaultAttachmentRelPath(
  noteKey: string | null,
  rawHref: string
): string {
  const decoded = safeDecodeHref(rawHref.trim()).replace(/\\/g, "/");
  if (decoded.startsWith("assets/")) return decoded;
  if (decoded.startsWith("./assets/")) return decoded.slice(2);
  if (noteKey && noteKey.includes("/")) {
    const parts = noteKey
      .slice(0, noteKey.lastIndexOf("/"))
      .split("/")
      .filter(Boolean);
    const stack = [...parts];
    for (const seg of decoded.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (stack.length > 0) stack.pop();
      } else {
        stack.push(seg);
      }
    }
    if (stack.length > 0) return stack.join("/");
  }
  return decoded.replace(/^(?:\.\.?\/)+/, "");
}

export function stripAttachmentPrefix(label: string): string {
  return label.replace(/^\s*(?:📎|📄|📁)\s*/u, "").trim();
}

export function formatAttachmentLinkText(fileName: string): string {
  const clean = stripAttachmentPrefix(fileName) || "附件";
  return `📎 ${clean}`;
}

export function buildAttachmentMarkdown(
  fileName: string,
  relPath: string
): string {
  return `[${formatAttachmentLinkText(fileName)}](${relPath})`;
}

export function getAttachmentCategory(nameOrPath: string): AttachmentCategory {
  const ext = getFileExtension(nameOrPath);
  if (ext === "pdf") return "pdf";
  if (["doc", "docx", "odt", "rtf", "pages"].includes(ext)) return "doc";
  if (["xls", "xlsx", "csv", "tsv", "ods", "numbers"].includes(ext)) return "sheet";
  if (["ppt", "pptx", "odp", "key"].includes(ext)) return "slide";
  if (["zip", "7z", "rar", "tar", "gz", "bz2", "xz"].includes(ext)) return "archive";
  if (["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus"].includes(ext)) return "audio";
  if (["mp4", "webm", "mov", "mkv", "avi"].includes(ext)) return "video";
  if (["epub", "azw3", "mobi", "cbz"].includes(ext)) return "ebook";
  if (
    [
      "ts",
      "tsx",
      "js",
      "jsx",
      "py",
      "rs",
      "go",
      "java",
      "c",
      "cpp",
      "h",
      "json",
      "yaml",
      "yml",
      "toml",
      "sql",
      "sh",
      "md",
      "txt",
      "log",
      "xml",
      "html",
      "css",
    ].includes(ext)
  ) {
    return "code";
  }
  return "file";
}

export function getAttachmentBadgeLabel(nameOrPath: string): string {
  const ext = getFileExtension(nameOrPath);
  if (ext) return ext.toUpperCase().slice(0, 5);
  return "FILE";
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface PhotoConfirmCandidate {
  fileName: string;
  mimeType: string;
  previewDataUrl: string;
  /** Native Android cache paths (zero base64 transfer when saving) */
  stdCachePath?: string;
  origCachePath?: string;
  /** Browser / desktop in-memory base64 payloads */
  stdBase64?: string;
  origBase64?: string;
  stdSizeBytes: number;
  origSizeBytes: number;
  stdWidth?: number;
  stdHeight?: number;
  origWidth?: number;
  origHeight?: number;
  source: "camera" | "gallery";
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = src;
  });
}

function dataUrlToBase64(dataUrl: string): string {
  const idx = dataUrl.indexOf(",");
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

function estimateBase64Bytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/**
 * Prepare a browser `File` image into both original and standard compressed variants
 * (max edge 2048px, JPEG 82%) for the Photo Confirm Sheet on mobile web / desktop.
 */
export async function prepareBrowserImageForConfirm(
  file: File,
  source: "camera" | "gallery" = "camera",
  maxEdge = 2048,
  quality = 0.82
): Promise<PhotoConfirmCandidate> {
  const origDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
  const origBase64 = dataUrlToBase64(origDataUrl);

  try {
    const img = await loadImageElement(origDataUrl);
    const origW = img.naturalWidth || img.width;
    const origH = img.naturalHeight || img.height;
    const longest = Math.max(origW, origH);
    const ratio = longest > maxEdge ? maxEdge / longest : 1;
    const stdW = Math.max(1, Math.round(origW * ratio));
    const stdH = Math.max(1, Math.round(origH * ratio));

    const canvas = document.createElement("canvas");
    canvas.width = stdW;
    canvas.height = stdH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, stdW, stdH);
    ctx.drawImage(img, 0, 0, stdW, stdH);

    const stdDataUrl = canvas.toDataURL("image/jpeg", quality);
    const stdBase64 = dataUrlToBase64(stdDataUrl);
    const stdSizeBytes = estimateBase64Bytes(stdBase64);

    // Lightweight preview
    const previewRatio = Math.max(stdW, stdH) > 960 ? 960 / Math.max(stdW, stdH) : 1;
    let previewDataUrl = stdDataUrl;
    if (previewRatio < 1) {
      const pc = document.createElement("canvas");
      pc.width = Math.max(1, Math.round(stdW * previewRatio));
      pc.height = Math.max(1, Math.round(stdH * previewRatio));
      const pctx = pc.getContext("2d");
      if (pctx) {
        pctx.drawImage(canvas, 0, 0, pc.width, pc.height);
        previewDataUrl = pc.toDataURL("image/jpeg", 0.78);
      }
    }

    const cleanName =
      file.name?.trim() ||
      `照片-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}.jpg`;

    return {
      fileName: cleanName.replace(/\.[^.]+$/, "") + ".jpg",
      mimeType: "image/jpeg",
      previewDataUrl,
      stdBase64,
      origBase64,
      stdSizeBytes,
      origSizeBytes: file.size || estimateBase64Bytes(origBase64),
      stdWidth: stdW,
      stdHeight: stdH,
      origWidth: origW,
      origHeight: origH,
      source,
    };
  } catch {
    return {
      fileName: file.name || `photo-${Date.now()}.jpg`,
      mimeType: file.type || "image/jpeg",
      previewDataUrl: origDataUrl,
      stdBase64: origBase64,
      origBase64,
      stdSizeBytes: file.size || estimateBase64Bytes(origBase64),
      origSizeBytes: file.size || estimateBase64Bytes(origBase64),
      source,
    };
  }
}

/**
 * Enhance a photographed document / whiteboard / paper note image:
 * stretches tonal contrast, brightens paper background toward crisp white, and deepens ink text.
 */
export async function enhanceDocumentPhotoDataUrl(
  sourceDataUrl: string,
  maxEdge = 2048
): Promise<{
  base64: string;
  previewDataUrl: string;
  sizeBytes: number;
  width: number;
  height: number;
}> {
  const img = await loadImageElement(sourceDataUrl);
  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  const ratio = Math.max(w0, h0) > maxEdge ? maxEdge / Math.max(w0, h0) : 1;
  const w = Math.max(1, Math.round(w0 * ratio));
  const h = Math.max(1, Math.round(h0 * ratio));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  // Sample luminance histogram to find adaptive black/white clip points (2% & 86% percentiles)
  const hist = new Uint32Array(256);
  const totalPixels = w * h;
  const step = Math.max(1, Math.floor(totalPixels / 60000));
  let sampled = 0;
  for (let p = 0; p < totalPixels; p += step) {
    const i = p * 4;
    const lum = Math.min(
      255,
      Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])
    );
    hist[lum] += 1;
    sampled += 1;
  }

  let acc = 0;
  let blackPoint = 20;
  let whitePoint = 215;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= sampled * 0.02) {
      blackPoint = Math.min(85, i);
      break;
    }
  }
  acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= sampled * 0.86) {
      whitePoint = Math.max(blackPoint + 40, Math.min(242, i));
      break;
    }
  }

  const span = Math.max(1, whitePoint - blackPoint);
  const contrastGain = 1.15;
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      let v = ((data[i + c] - blackPoint) / span) * 255;
      // Gentle S-curve / paper-white push
      v = (v - 128) * contrastGain + 136;
      if (v > 224) v = 224 + (v - 224) * 1.45;
      data[i + c] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }
  }
  ctx.putImageData(imageData, 0, 0);

  const outDataUrl = canvas.toDataURL("image/jpeg", 0.84);
  const base64 = dataUrlToBase64(outDataUrl);
  return {
    base64,
    previewDataUrl: outDataUrl,
    sizeBytes: estimateBase64Bytes(base64),
    width: w,
    height: h,
  };
}

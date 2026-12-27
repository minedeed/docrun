import Image from "@tiptap/extension-image";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { NodeView } from "@tiptap/pm/view";
import { loadVaultAssetBlobUrl } from "../lib/ipc";
import { useDocRunStore } from "../store/docrunStore";
import { openGlobalImageLightbox } from "./ImageLightbox";

const resolvedBlobCache = new Map<string, string>();
const inFlightLoads = new Map<string, Promise<string | null>>();
const measuredHeightCache = new Map<string, number>();

// --- Typing-priority pause: never start heavy image IPC/decodes while actively typing ---
let lastTypingTimestamp = 0;

export function notifyEditorTyping(): void {
  lastTypingTimestamp =
    typeof performance !== "undefined" ? performance.now() : Date.now();
}

function msSinceLastTyping(): number {
  const now =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  return now - lastTypingTimestamp;
}

// --- Single shared IntersectionObserver for ALL vault images ---
type IntersectCallback = (isIntersecting: boolean) => void;
const observerCallbacks = new WeakMap<Element, IntersectCallback>();
let sharedObserver: IntersectionObserver | null = null;

function getSharedObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const cb = observerCallbacks.get(entry.target);
          if (cb) cb(entry.isIntersecting);
        }
      },
      { rootMargin: "360px 0px" }
    );
  }
  return sharedObserver;
}

// --- Global concurrency limiter (max 2 concurrent IPC + WebP decodes) ---
const MAX_CONCURRENT_IMAGE_LOADS = 2;
let activeLoads = 0;
const loadQueue: Array<() => void> = [];

function scheduleImageTask<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activeLoads += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeLoads -= 1;
          const next = loadQueue.shift();
          if (next) next();
        });
    };
    if (activeLoads < MAX_CONCURRENT_IMAGE_LOADS) {
      run();
    } else {
      loadQueue.push(run);
    }
  });
}

function loadAssetWithDedupe(
  cacheKey: string,
  candidates: string[]
): Promise<string | null> {
  const existing = resolvedBlobCache.get(cacheKey);
  if (existing) return Promise.resolve(existing);

  const pending = inFlightLoads.get(cacheKey);
  if (pending) return pending;

  const promise = scheduleImageTask(async () => {
    for (const rel of candidates) {
      const blobUrl = await loadVaultAssetBlobUrl(rel);
      if (blobUrl) {
        resolvedBlobCache.set(cacheKey, blobUrl);
        return blobUrl;
      }
    }
    return null;
  }).finally(() => {
    inFlightLoads.delete(cacheKey);
  });

  inFlightLoads.set(cacheKey, promise);
  return promise;
}

// --- LRU cap on live decoded RGBA image textures (keeps 65-image docs at ~45MB instead of 240MB+) ---
const MAX_LIVE_DECODED_IMAGES = 16;

interface RecyclableImageView {
  inView: boolean;
  recycleBitmap: () => void;
}

const liveDecodedViews = new Set<RecyclableImageView>();

function registerLiveDecodedView(view: RecyclableImageView): void {
  liveDecodedViews.delete(view);
  liveDecodedViews.add(view);
  if (liveDecodedViews.size <= MAX_LIVE_DECODED_IMAGES) return;

  for (const candidate of liveDecodedViews) {
    if (candidate === view || candidate.inView) continue;
    liveDecodedViews.delete(candidate);
    candidate.recycleBitmap();
    if (liveDecodedViews.size <= MAX_LIVE_DECODED_IMAGES) break;
  }
}

function safeDecodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function resolveVaultAssetCandidates(
  noteKey: string | null,
  rawSrc: string
): string[] {
  const decoded = safeDecodePath(rawSrc.trim()).replace(/^\.\//, "");
  const out: string[] = [];

  if (noteKey && noteKey.includes("/")) {
    const noteDirParts = noteKey
      .slice(0, noteKey.lastIndexOf("/"))
      .split("/")
      .filter(Boolean);
    const stack = [...noteDirParts];
    let escaped = false;
    for (const seg of decoded.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (stack.length === 0) {
          escaped = true;
          break;
        }
        stack.pop();
      } else {
        stack.push(seg);
      }
    }
    if (!escaped && stack.length > 0) {
      out.push(stack.join("/"));
    }
  }

  if (!decoded.startsWith("..") && !out.includes(decoded)) {
    out.push(decoded);
  }
  return out;
}

/**
 * Pure vanilla DOM ProseMirror NodeView for local Vault images.
 * - ZERO React portals / ZERO Zustand hook subscriptions (eliminates 65+ portals in large docs).
 * - `ignoreMutation: () => true` so async image swaps NEVER trigger ProseMirror MutationObserver.
 * - Off-thread `img.decode()` before DOM swap so decoding 1700px WebPs never stalls scrolling or typing.
 * - Scroll-dwell gate (140ms) + typing-priority pause + max-2 concurrency + LRU off-screen texture cap.
 */
class VaultImageDomNodeView implements NodeView, RecyclableImageView {
  dom: HTMLSpanElement;
  inView = false;

  private rawSrc = "";
  private alt = "";
  private title = "";
  private cacheKey = "";
  private isExternalOrData = false;
  private selected = false;
  private destroyed = false;
  private hasLiveImg = false;
  private loadingStarted = false;
  private loadSeq = 0;
  private dwellTimer: number | null = null;
  private imgEl: HTMLImageElement | null = null;

  constructor(node: ProseMirrorNode) {
    this.dom = document.createElement("span");
    this.dom.className = "my-2 inline-block max-w-full align-middle";
    this.dom.contentEditable = "false";

    this.applyNodeAttrs(node);
    this.renderPlaceholder("图片将在停留时加载");
    this.observe();
  }

  private applyNodeAttrs(node: ProseMirrorNode): boolean {
    const nextSrc = ((node.attrs.src as string | null) ?? "").trim();
    const nextAlt = (node.attrs.alt as string | null) ?? "";
    const nextTitle = (node.attrs.title as string | null) ?? "";
    const activeNotePath = useDocRunStore.getState().activeNotePath;
    const nextKey = `${activeNotePath ?? ""}::${nextSrc}`;

    const srcChanged = nextSrc !== this.rawSrc || nextKey !== this.cacheKey;
    this.rawSrc = nextSrc;
    this.alt = nextAlt;
    this.title = nextTitle;
    this.cacheKey = nextKey;
    this.isExternalOrData =
      !nextSrc ||
      nextSrc.startsWith("http://") ||
      nextSrc.startsWith("https://") ||
      nextSrc.startsWith("blob:") ||
      nextSrc.startsWith("data:");

    if (this.imgEl && !srcChanged) {
      this.imgEl.alt = this.alt;
      if (this.title) this.imgEl.title = this.title;
      else this.imgEl.removeAttribute("title");
    }
    return srcChanged;
  }

  private applySelectionStyle(): void {
    if (!this.imgEl) return;
    this.imgEl.className = this.selected
      ? "max-w-full cursor-zoom-in rounded-lg border border-sky-400 ring-2 ring-sky-400/40"
      : "max-w-full cursor-zoom-in rounded-lg border border-slate-700/60";
  }

  private renderPlaceholder(label: string): void {
    const knownH = measuredHeightCache.get(this.cacheKey);
    this.dom.innerHTML = "";
    this.imgEl = null;
    this.hasLiveImg = false;

    const box = document.createElement("span");
    box.className =
      "inline-flex min-w-[200px] items-center justify-center rounded-lg border border-slate-800/80 bg-slate-900/40 px-3 py-1.5 text-xs text-slate-500";
    if (knownH && knownH > 40) {
      box.style.height = `${knownH}px`;
      box.style.width = "100%";
    } else {
      box.style.height = "96px";
    }
    box.textContent = label;
    this.dom.appendChild(box);
  }

  private renderError(): void {
    this.dom.innerHTML = "";
    this.imgEl = null;
    this.hasLiveImg = false;

    const badge = document.createElement("span");
    badge.className =
      "inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/70 px-3 py-1.5 font-mono text-xs text-slate-400";
    badge.textContent = `图片未找到：${safeDecodePath(this.rawSrc)}`;
    this.dom.appendChild(badge);
  }

  private observe(): void {
    const observer = getSharedObserver();
    if (!observer) {
      this.inView = true;
      this.scheduleLoad(0);
      return;
    }

    observerCallbacks.set(this.dom, (isIntersecting) => {
      if (this.destroyed) return;
      this.inView = isIntersecting;
      if (isIntersecting) {
        if (this.hasLiveImg) {
          registerLiveDecodedView(this);
          return;
        }
        const alreadyCached =
          this.isExternalOrData || resolvedBlobCache.has(this.cacheKey);
        this.scheduleLoad(alreadyCached ? 30 : 140);
      } else {
        if (this.dwellTimer !== null) {
          window.clearTimeout(this.dwellTimer);
          this.dwellTimer = null;
        }
      }
    });
    observer.observe(this.dom);
  }

  private scheduleLoad(delayMs: number): void {
    if (this.destroyed || this.hasLiveImg || this.loadingStarted) return;
    if (this.dwellTimer !== null) {
      window.clearTimeout(this.dwellTimer);
    }
    this.dwellTimer = window.setTimeout(() => {
      this.dwellTimer = null;
      if (this.destroyed || !this.inView || this.hasLiveImg) return;

      // Defer image work while user is actively typing so keystrokes always win CPU
      const sinceTyping = msSinceLastTyping();
      if (sinceTyping < 350) {
        this.scheduleLoad(350 - sinceTyping + 30);
        return;
      }

      void this.startLoad();
    }, delayMs);
  }

  private async startLoad(): Promise<void> {
    if (this.destroyed || this.hasLiveImg || this.loadingStarted) return;
    this.loadingStarted = true;
    const seq = ++this.loadSeq;

    try {
      let srcUrl: string | null = null;
      if (this.isExternalOrData) {
        srcUrl = this.rawSrc;
      } else {
        const activeNotePath = useDocRunStore.getState().activeNotePath;
        const candidates = resolveVaultAssetCandidates(
          activeNotePath,
          this.rawSrc
        );
        srcUrl = await loadAssetWithDedupe(this.cacheKey, candidates);
      }

      if (this.destroyed || seq !== this.loadSeq) return;
      if (!srcUrl) {
        this.renderError();
        return;
      }

      // Decode WebP/PNG off the paint thread BEFORE attaching to DOM so scrolling & editing never hitch
      const img = document.createElement("img");
      img.decoding = "async";
      img.loading = "eager";
      img.alt = this.alt;
      img.title = this.title ? `${this.title}（双击查看大图）` : "双击查看大图";
      img.src = srcUrl;
      img.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openGlobalImageLightbox({
          src: img.currentSrc || img.src,
          alt: this.alt || safeDecodePath(this.rawSrc),
        });
      });

      if (typeof img.decode === "function") {
        await img.decode().catch(() => {});
      }

      if (this.destroyed || seq !== this.loadSeq) return;
      if (!this.inView) {
        // User scrolled far away while decoding; skip mounting texture to save GPU RAM
        this.loadingStarted = false;
        return;
      }

      img.onerror = () => {
        if (!this.destroyed && seq === this.loadSeq) {
          this.renderError();
        }
      };

      this.imgEl = img;
      this.applySelectionStyle();
      this.dom.innerHTML = "";
      this.dom.appendChild(img);
      this.hasLiveImg = true;
      registerLiveDecodedView(this);

      // Record rendered height once painted so off-screen recycling preserves exact scrollbar height
      window.requestAnimationFrame(() => {
        if (this.destroyed || !this.imgEl) return;
        const h = Math.round(this.imgEl.getBoundingClientRect().height);
        if (h > 40) {
          measuredHeightCache.set(this.cacheKey, h);
        }
      });
    } finally {
      if (seq === this.loadSeq) {
        this.loadingStarted = false;
      }
    }
  }

  recycleBitmap(): void {
    if (this.destroyed || this.inView || !this.hasLiveImg) return;
    if (this.imgEl) {
      const h = Math.round(this.imgEl.getBoundingClientRect().height);
      if (h > 40) {
        measuredHeightCache.set(this.cacheKey, h);
      }
    }
    this.loadSeq += 1;
    this.loadingStarted = false;
    this.renderPlaceholder("");
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "image") return false;
    const srcChanged = this.applyNodeAttrs(node);
    if (srcChanged) {
      liveDecodedViews.delete(this);
      this.loadSeq += 1;
      this.loadingStarted = false;
      this.renderPlaceholder("加载本地图片中...");
      if (this.inView) {
        this.scheduleLoad(40);
      }
    }
    return true;
  }

  selectNode(): void {
    this.selected = true;
    this.applySelectionStyle();
  }

  deselectNode(): void {
    this.selected = false;
    this.applySelectionStyle();
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.destroyed = true;
    this.loadSeq += 1;
    if (this.dwellTimer !== null) {
      window.clearTimeout(this.dwellTimer);
      this.dwellTimer = null;
    }
    liveDecodedViews.delete(this);
    const observer = getSharedObserver();
    if (observer) {
      observer.unobserve(this.dom);
    }
    observerCallbacks.delete(this.dom);
  }
}

/**
 * Vault-aware TipTap Image extension using a zero-React vanilla DOM NodeView
 * with off-thread decoding, typing-priority pause, and LRU GPU texture recycling.
 */
export const VaultImage = Image.extend({
  inline: true,
  group: "inline",

  addNodeView() {
    return ({ node }) => new VaultImageDomNodeView(node);
  },
});

import { Node, mergeAttributes } from "@tiptap/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { NodeView } from "@tiptap/pm/view";
import {
  formatAttachmentLinkText,
  formatAttachmentSize,
  getAttachmentBadgeLabel,
  getAttachmentCategory,
  isVaultAttachmentHref,
  normalizeVaultAttachmentRelPath,
  safeDecodeHref,
  stripAttachmentPrefix,
  type AttachmentCategory,
} from "../lib/attachments";
import {
  inspectVaultAttachment,
  openVaultAttachment,
  type VaultAttachmentMeta,
} from "../lib/ipc";
import { getAndroidNativeBridge } from "../lib/ipc/transport";
import { useDocRunStore } from "../store/docrunStore";

const metaCache = new Map<string, VaultAttachmentMeta | null>();
const inFlightMeta = new Map<string, Promise<VaultAttachmentMeta | null>>();

function loadMetaCached(relPath: string): Promise<VaultAttachmentMeta | null> {
  if (metaCache.has(relPath)) {
    return Promise.resolve(metaCache.get(relPath) ?? null);
  }
  const existing = inFlightMeta.get(relPath);
  if (existing) return existing;
  const p = inspectVaultAttachment(relPath)
    .then((meta) => {
      metaCache.set(relPath, meta);
      return meta;
    })
    .finally(() => {
      inFlightMeta.delete(relPath);
    });
  inFlightMeta.set(relPath, p);
  return p;
}

export interface VaultAttachmentActionHandlers {
  onToast?: (msg: string) => void;
  onOpenPdfInReader?: (meta: VaultAttachmentMeta) => void;
}

const activeHandlers: VaultAttachmentActionHandlers = {};

export function setVaultAttachmentActionHandlers(
  handlers: VaultAttachmentActionHandlers
): void {
  activeHandlers.onToast = handlers.onToast;
  activeHandlers.onOpenPdfInReader = handlers.onOpenPdfInReader;
}

function badgeToneClasses(category: AttachmentCategory): string {
  switch (category) {
    case "pdf":
      return "border-rose-500/35 bg-rose-500/15 text-rose-400";
    case "doc":
      return "border-sky-500/35 bg-sky-500/15 text-sky-400";
    case "sheet":
      return "border-emerald-500/35 bg-emerald-500/15 text-emerald-400";
    case "slide":
      return "border-amber-500/35 bg-amber-500/15 text-amber-400";
    case "archive":
      return "border-violet-500/35 bg-violet-500/15 text-violet-400";
    case "audio":
      return "border-fuchsia-500/35 bg-fuchsia-500/15 text-fuchsia-400";
    case "video":
      return "border-indigo-500/35 bg-indigo-500/15 text-indigo-400";
    case "ebook":
      return "border-teal-500/35 bg-teal-500/15 text-teal-400";
    case "code":
      return "border-cyan-500/35 bg-cyan-500/15 text-cyan-400";
    default:
      return "border-slate-500/35 bg-slate-500/15 text-slate-300";
  }
}

/**
 * Pure vanilla DOM ProseMirror NodeView for Vault file attachments
 * (`[📎 filename.pdf](assets/filename-a1b2c3d4.pdf)`).
 * Zero React portals so large documents with dozens of attachments remain instant.
 */
class VaultAttachmentDomNodeView implements NodeView {
  dom: HTMLSpanElement;
  private href = "";
  private name = "";
  private relPath = "";
  private selected = false;
  private destroyed = false;
  private meta: VaultAttachmentMeta | null = null;
  private sizeEl: HTMLSpanElement | null = null;
  private cardEl: HTMLSpanElement | null = null;

  constructor(node: ProseMirrorNode) {
    this.dom = document.createElement("span");
    this.dom.className = "my-1 inline-block max-w-full align-middle";
    this.dom.contentEditable = "false";
    this.applyNode(node);
    this.render();
    this.fetchMeta();
  }

  private applyNode(node: ProseMirrorNode): boolean {
    const nextHref = safeDecodeHref(String(node.attrs.href ?? "").trim());
    const nextName =
      stripAttachmentPrefix(String(node.attrs.name ?? "").trim()) ||
      nextHref.split("/").pop() ||
      "附件";
    const activeNotePath = useDocRunStore.getState().activeNotePath;
    const nextRel = normalizeVaultAttachmentRelPath(activeNotePath, nextHref);
    const changed =
      nextHref !== this.href || nextName !== this.name || nextRel !== this.relPath;
    this.href = nextHref;
    this.name = nextName;
    this.relPath = nextRel;
    return changed;
  }

  private applySelectionStyle(): void {
    if (!this.cardEl) return;
    if (this.selected) {
      this.cardEl.classList.add("ring-2", "ring-sky-400/50", "border-sky-400/70");
    } else {
      this.cardEl.classList.remove("ring-2", "ring-sky-400/50", "border-sky-400/70");
    }
  }

  private fetchMeta(): void {
    const targetRel = this.relPath;
    if (!targetRel) return;
    void loadMetaCached(targetRel).then((m) => {
      if (this.destroyed || this.relPath !== targetRel) return;
      this.meta = m;
      if (this.sizeEl) {
        if (!m) {
          this.sizeEl.textContent = "本地附件";
        } else if (!m.exists) {
          this.sizeEl.textContent = "文件缺失";
          this.sizeEl.className = "text-[11px] text-rose-400";
        } else {
          this.sizeEl.textContent = formatAttachmentSize(m.size_bytes);
          this.sizeEl.className = "text-[11px] text-slate-500";
        }
      }
    });
  }

  private async handleOpen(opts?: {
    revealInFolder?: boolean;
    shareOnly?: boolean;
    inBuiltInReader?: boolean;
  }): Promise<void> {
    if (!this.relPath) return;
    try {
      if (opts?.inBuiltInReader) {
        const meta = this.meta ?? (await loadMetaCached(this.relPath));
        if (meta?.exists && activeHandlers.onOpenPdfInReader) {
          activeHandlers.onOpenPdfInReader(meta);
          return;
        }
      }
      await openVaultAttachment(this.relPath, {
        revealInFolder: opts?.revealInFolder,
        shareOnly: opts?.shareOnly,
      });
    } catch (err) {
      activeHandlers.onToast?.(
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private render(): void {
    this.dom.innerHTML = "";
    const category = getAttachmentCategory(this.name || this.relPath);
    const badgeLabel = getAttachmentBadgeLabel(this.name || this.relPath);
    const isAndroid = Boolean(getAndroidNativeBridge()?.openAttachment);

    const card = document.createElement("span");
    card.className =
      "docrun-attachment-card inline-flex max-w-full cursor-pointer select-none items-center gap-2 rounded-xl border border-slate-700/70 bg-slate-900/70 px-2.5 py-1.5 text-left align-middle transition hover:border-sky-500/50 hover:bg-slate-800/80";
    card.title = `${this.name} (${this.relPath})`;
    this.cardEl = card;

    const badge = document.createElement("span");
    badge.className = `inline-flex shrink-0 items-center justify-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-tight ${badgeToneClasses(category)}`;
    badge.textContent = badgeLabel;
    card.appendChild(badge);

    const info = document.createElement("span");
    info.className = "flex min-w-0 flex-col leading-tight";

    const titleEl = document.createElement("span");
    titleEl.className =
      "max-w-[200px] truncate text-xs font-medium text-slate-200 sm:max-w-[280px]";
    titleEl.textContent = this.name;
    info.appendChild(titleEl);

    const sizeEl = document.createElement("span");
    sizeEl.className = "text-[11px] text-slate-500";
    sizeEl.textContent = this.meta
      ? this.meta.exists
        ? formatAttachmentSize(this.meta.size_bytes)
        : "文件缺失"
      : "本地附件";
    this.sizeEl = sizeEl;
    info.appendChild(sizeEl);
    card.appendChild(info);

    const actions = document.createElement("span");
    actions.className = "ml-1 inline-flex shrink-0 items-center gap-1";

    if (category === "pdf" && activeHandlers.onOpenPdfInReader) {
      const readerBtn = document.createElement("button");
      readerBtn.type = "button";
      readerBtn.className =
        "rounded-md border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20";
      readerBtn.textContent = "阅读";
      readerBtn.title = "在 DocRun 内置阅读器中打开 PDF";
      readerBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.handleOpen({ inBuiltInReader: true });
      });
      actions.appendChild(readerBtn);
    }

    const auxBtn = document.createElement("button");
    auxBtn.type = "button";
    auxBtn.className =
      "rounded-md border border-slate-700/70 bg-slate-800/60 px-1.5 py-0.5 text-[11px] text-slate-300 hover:border-slate-500 hover:text-slate-100";
    auxBtn.textContent = isAndroid ? "分享" : "目录";
    auxBtn.title = isAndroid ? "调用系统分享此附件" : "在文件夹中显示此附件";
    auxBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.handleOpen(
        isAndroid ? { shareOnly: true } : { revealInFolder: true }
      );
    });
    actions.appendChild(auxBtn);

    card.appendChild(actions);

    card.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.handleOpen();
    });

    this.dom.appendChild(card);
    this.applySelectionStyle();
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type.name !== "vaultAttachment") return false;
    if (this.applyNode(node)) {
      this.meta = null;
      this.render();
      this.fetchMeta();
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

  stopEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null;
    if (target?.closest("button")) return true;
    if (event.type === "click") return true;
    return false;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

export const VaultAttachment = Node.create({
  name: "vaultAttachment",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,
  priority: 1000,

  addAttributes() {
    return {
      href: { default: "" },
      name: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: "a[href]",
        priority: 1000,
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          const href = el.getAttribute("href") ?? "";
          if (!isVaultAttachmentHref(href)) return false;
          if (el.querySelector("img")) return false;
          const rawText = (el.textContent ?? "").trim();
          const decodedHref = safeDecodeHref(href);
          const name =
            stripAttachmentPrefix(rawText) ||
            decodedHref.split("/").pop() ||
            "附件";
          return {
            href: decodedHref,
            name,
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const href = String(HTMLAttributes.href ?? "");
    const name = String(HTMLAttributes.name ?? "附件");
    return [
      "a",
      mergeAttributes(HTMLAttributes, {
        href,
        "data-vault-attachment": "true",
        "data-attachment-name": name,
        class: "docrun-attachment-link",
      }),
      formatAttachmentLinkText(name),
    ];
  },

  addNodeView() {
    return ({ node }) => new VaultAttachmentDomNodeView(node);
  },
});

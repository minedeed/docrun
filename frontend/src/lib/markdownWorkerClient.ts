import type { JSONContent } from "@tiptap/react";
import { markdownToHtml, postProcessMarkdownHtml } from "./markdown";
import { tiptapJsonToMarkdown } from "./tiptapJsonToMarkdown";

interface PendingRequest {
  resolve: (result: string) => void;
  reject: (err: Error) => void;
}

let workerInstance: Worker | null = null;
let workerUnavailable = false;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

function ensureWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === "undefined") {
    return null;
  }
  if (workerInstance) {
    return workerInstance;
  }
  try {
    const w = new Worker(new URL("./markdownWorker.ts", import.meta.url), {
      type: "module",
    });
    w.onmessage = (
      event: MessageEvent<{ id: number; result?: string; error?: string }>
    ) => {
      const { id, result, error } = event.data;
      const req = pending.get(id);
      if (!req) return;
      pending.delete(id);
      if (error) {
        req.reject(new Error(error));
      } else {
        req.resolve(result ?? "");
      }
    };
    w.onerror = () => {
      workerUnavailable = true;
      workerInstance = null;
      for (const req of pending.values()) {
        req.reject(new Error("Markdown Web Worker error"));
      }
      pending.clear();
    };
    workerInstance = w;
    return w;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

/**
 * Pre-warm the Web Worker thread during idle time after app launch so the very first
 * edit or large-doc parse never pays WebKitGTK's Worker startup latency.
 */
export function prewarmMarkdownWorker(): void {
  ensureWorker();
}

/**
 * Serialize a TipTap JSON document into GFM Markdown on a dedicated Web Worker sub-thread.
 */
export async function serializeDocInWorker(doc: JSONContent): Promise<string> {
  const worker = ensureWorker();
  if (!worker) {
    return tiptapJsonToMarkdown(doc);
  }
  const id = nextRequestId++;
  return new Promise<string>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, type: "serialize", doc });
    } catch {
      pending.delete(id);
      resolve(tiptapJsonToMarkdown(doc));
    }
  });
}

/**
 * Parse a large Markdown document into TipTap-compatible HTML on the Web Worker sub-thread.
 */
export async function parseMarkdownInWorker(markdown: string): Promise<string> {
  const worker = ensureWorker();
  if (!worker) {
    return markdownToHtml(markdown);
  }
  const id = nextRequestId++;
  const rawHtml = await new Promise<string>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, type: "parse", markdown });
    } catch {
      pending.delete(id);
      resolve(markdownToHtml(markdown));
    }
  });
  return postProcessMarkdownHtml(rawHtml);
}

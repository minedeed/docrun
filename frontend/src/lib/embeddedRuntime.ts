import type { RunEvent } from "./ipc";

const activeWorkers = new Map<string, { terminate: () => void }>();

export function isEmbeddedJsLanguage(lang: string): boolean {
  const k = lang.trim().toLowerCase();
  return k === "javascript" || k === "js" || k === "mjs" || k === "node";
}

export function prepareEmbeddedJsSnippet(raw: string): {
  code: string;
  wrapped: boolean;
} {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\n") || trimmed.startsWith("//")) {
    return { code: raw, wrapped: false };
  }
  const clean = trimmed.replace(/;+$/, "").trim();
  if (
    clean.includes("console.") ||
    clean.includes(";") ||
    /^(?:const|let|var|function|async\s+function|class|import|export|for|while|if|switch|try|return|throw)\b/.test(
      clean
    ) ||
    /(^|[^!<>=:])=(?![=>])/.test(clean)
  ) {
    return { code: raw, wrapped: false };
  }
  return { code: `console.log(${clean});\n`, wrapped: true };
}

/**
 * Build an isolated Web Worker source script that captures console output,
 * provides `readline()`/`input()` from stdin, and optionally blocks network APIs.
 */
export function buildEmbeddedWorkerScript(params: {
  code: string;
  stdin?: string;
  allowNetwork?: boolean;
}): string {
  const stdinLines = JSON.stringify((params.stdin ?? "").split(/\r?\n/));
  const prepared = prepareEmbeddedJsSnippet(params.code);
  const userCode = JSON.stringify(prepared.code);
  const blockNet = !params.allowNetwork;

  return `
"use strict";
const __format = (...args) => args.map((a) => {
  if (typeof a === "string") return a;
  try { return JSON.stringify(a); } catch { return String(a); }
}).join(" ");

const console = {
  log: (...a) => self.postMessage({ type: "stdout", chunk: __format(...a) + "\\n" }),
  info: (...a) => self.postMessage({ type: "stdout", chunk: __format(...a) + "\\n" }),
  warn: (...a) => self.postMessage({ type: "stderr", chunk: __format(...a) + "\\n" }),
  error: (...a) => self.postMessage({ type: "stderr", chunk: __format(...a) + "\\n" }),
};

const __stdinLines = ${stdinLines};
let __stdinIdx = 0;
function readline() {
  return __stdinIdx < __stdinLines.length ? __stdinLines[__stdinIdx++] : "";
}
function input() { return readline(); }

${
  blockNet
    ? `
self.fetch = () => Promise.reject(new Error("Network access blocked by DocRun offline sandbox"));
self.XMLHttpRequest = function() { throw new Error("Network access blocked by DocRun offline sandbox"); };
self.WebSocket = function() { throw new Error("Network access blocked by DocRun offline sandbox"); };
self.importScripts = function() { throw new Error("importScripts blocked by DocRun offline sandbox"); };
`
    : ""
}

(async () => {
  try {
    const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
    const fn = new AsyncFunction("console", "readline", "input", ${userCode});
    await fn(console, readline, input);
    self.postMessage({ type: "done", exitCode: 0 });
  } catch (err) {
    const msg = err && err.stack ? String(err.stack) : String(err);
    self.postMessage({ type: "stderr", chunk: msg + "\\n" });
    self.postMessage({ type: "done", exitCode: 1 });
  }
})();
`;
}

/**
 * Execute JavaScript locally inside an isolated Web Worker (for Mobile / Browser offline mode).
 */
export async function runEmbeddedJavaScript(params: {
  runId: string;
  code: string;
  stdin?: string;
  allowNetwork?: boolean;
  timeoutMs?: number;
  onEvent: (event: RunEvent) => void;
}): Promise<void> {
  const started = performance.now();
  const timeoutMs = params.timeoutMs ?? 8000;
  const prepared = prepareEmbeddedJsSnippet(params.code);
  if (prepared.wrapped) {
    params.onEvent({
      type: "stage",
      name: "wrapped:已自动打印单行 JavaScript 表达式结果",
    });
  }
  params.onEvent({ type: "stage", name: "running" });

  if (typeof Worker === "undefined") {
    params.onEvent({
      type: "stderr",
      chunk: "当前运行环境不支持 Web Worker，请连接桌面端或局域网伴侣运行。\n",
    });
    params.onEvent({
      type: "finished",
      exit_code: 1,
      elapsed_ms: Math.round(performance.now() - started),
      timed_out: false,
      cancelled: false,
    });
    return;
  }

  const script = buildEmbeddedWorkerScript({
    code: params.code,
    stdin: params.stdin,
    allowNetwork: params.allowNetwork,
  });
  const blob = new Blob([script], { type: "application/javascript" });
  const blobUrl = URL.createObjectURL(blob);

  await new Promise<void>((resolve) => {
    const worker = new Worker(blobUrl);
    let settled = false;

    const finish = (
      exitCode: number | null,
      timedOut: boolean,
      cancelled: boolean
    ) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      activeWorkers.delete(params.runId);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
      params.onEvent({
        type: "finished",
        exit_code: exitCode,
        elapsed_ms: Math.round(performance.now() - started),
        timed_out: timedOut,
        cancelled,
      });
      resolve();
    };

    const timer = window.setTimeout(() => {
      finish(null, true, false);
    }, timeoutMs);

    activeWorkers.set(params.runId, {
      terminate: () => finish(null, false, true),
    });

    worker.onmessage = (e: MessageEvent) => {
      const data = e.data as
        | { type: "stdout"; chunk: string }
        | { type: "stderr"; chunk: string }
        | { type: "done"; exitCode: number };
      if (data.type === "stdout") {
        params.onEvent({ type: "stdout", chunk: data.chunk });
      } else if (data.type === "stderr") {
        params.onEvent({ type: "stderr", chunk: data.chunk });
      } else if (data.type === "done") {
        finish(data.exitCode, false, false);
      }
    };

    worker.onerror = (err) => {
      params.onEvent({
        type: "stderr",
        chunk: `${err.message || "Worker runtime error"}\n`,
      });
      finish(1, false, false);
    };
  });
}

export function stopEmbeddedRun(runId: string): boolean {
  const entry = activeWorkers.get(runId);
  if (!entry) return false;
  entry.terminate();
  return true;
}

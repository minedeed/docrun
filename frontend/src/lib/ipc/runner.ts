import { Channel, invoke } from "@tauri-apps/api/core";
import {
  isEmbeddedJsLanguage,
  runEmbeddedJavaScript,
  stopEmbeddedRun,
} from "../embeddedRuntime";
import type { AppStatus } from "./sharedTypes";
import {
  companionApiFetch,
  companionTestConnection,
  getCompanionClientConfig,
  isTauriRuntime,
  setDetectedBackendPlatform,
  type CompanionClientConfig,
} from "./transport";

export interface RunnerInfo {
  id: string;
  display_name: string;
  aliases: string[];
  file_ext: string;
  timeout_secs: number;
  memory_mb: number;
  allow_network: boolean;
  installed: boolean;
  resolved_program?: string | null;
}

export interface RunOptions {
  stdin?: string;
  allow_network?: boolean;
  timeout_secs?: number;
  interactive_stdin?: boolean;
}

export interface CustomRunnerFile {
  id: string;
  display_name: string;
  toml_content: string;
}

export type RunEvent =
  | { type: "stage"; name: string }
  | { type: "stdout"; chunk: string }
  | { type: "stderr"; chunk: string }
  | { type: "truncated" }
  | {
      type: "finished";
      exit_code: number | null;
      elapsed_ms: number;
      timed_out: boolean;
      cancelled: boolean;
    };

export async function fetchAppStatus(): Promise<AppStatus> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        return await companionTestConnection(companion.url, companion.token);
      } catch {
        // Fall back to embedded worker mode if companion unreachable
      }
    }
    return {
      app: "DocRun (Web / Mobile)",
      version: "0.1.0",
      homepage: "https://docrun.ink",
      sandbox: {
        platform: "web-worker",
        backend: "embedded-js-worker",
        available: true,
        fs_isolation: true,
        net_isolation: true,
        note: "内置离线 Web Worker 可直接运行 JavaScript；连接「局域网桌面伴侣」后可远程运行 Python/C/C++/Rust/Go。",
      },
    };
  }
  const status = await invoke<AppStatus>("ping");
  setDetectedBackendPlatform(status.sandbox?.platform ?? null);
  return status;
}

export async function fetchRunners(): Promise<RunnerInfo[]> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        const resp = await fetch(
          `${companion.url.replace(/\/+$/, "")}/api/runners`,
          { headers: { "X-DocRun-Token": companion.token } }
        );
        if (resp.ok) {
          return (await resp.json()) as RunnerInfo[];
        }
      } catch {
        // Fall through to embedded JS runner defaults
      }
    }
    return [
      { id: "javascript", display_name: "JavaScript (内置 Worker)", aliases: ["js", "node", "mjs"], file_ext: "mjs", timeout_secs: 8, memory_mb: 128, allow_network: false, installed: true },
      { id: "python", display_name: "Python", aliases: ["py"], file_ext: "py", timeout_secs: 10, memory_mb: 256, allow_network: false, installed: false },
      { id: "c", display_name: "C (GCC)", aliases: ["gcc"], file_ext: "c", timeout_secs: 10, memory_mb: 256, allow_network: false, installed: false },
      { id: "cpp", display_name: "C++ (G++)", aliases: ["c++"], file_ext: "cpp", timeout_secs: 10, memory_mb: 256, allow_network: false, installed: false },
      { id: "rust", display_name: "Rust (rustc)", aliases: ["rs"], file_ext: "rs", timeout_secs: 15, memory_mb: 512, allow_network: false, installed: false },
      { id: "go", display_name: "Go", aliases: ["golang"], file_ext: "go", timeout_secs: 15, memory_mb: 512, allow_network: false, installed: false },
      { id: "bash", display_name: "Bash / Shell", aliases: ["sh"], file_ext: "sh", timeout_secs: 10, memory_mb: 128, allow_network: false, installed: false },
    ];
  }
  return invoke<RunnerInfo[]>("list_runners");
}

async function runViaLanCompanion(
  companion: CompanionClientConfig,
  params: {
    runId: string;
    language: string;
    code: string;
    options?: RunOptions;
    onEvent: (event: RunEvent) => void;
  }
): Promise<void> {
  const resp = await fetch(`${companion.url.replace(/\/+$/, "")}/api/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-DocRun-Token": companion.token,
    },
    body: JSON.stringify({
      run_id: params.runId,
      language: params.language,
      code: params.code,
      options: params.options ?? {},
    }),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`桌面伴侣返回 HTTP ${resp.status}`);
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIdx = buffer.indexOf("\n");
    while (newlineIdx >= 0) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (line) {
        try {
          params.onEvent(JSON.parse(line) as RunEvent);
        } catch {
          // ignore malformed line
        }
      }
      newlineIdx = buffer.indexOf("\n");
    }
  }
}

export async function runCodeSnippet(params: {
  runId: string;
  language: string;
  code: string;
  options?: RunOptions;
  onEvent: (event: RunEvent) => void;
}): Promise<void> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      await runViaLanCompanion(companion, params);
      return;
    }
    if (isEmbeddedJsLanguage(params.language)) {
      await runEmbeddedJavaScript({
        runId: params.runId,
        code: params.code,
        stdin: params.options?.stdin,
        allowNetwork: params.options?.allow_network,
        timeoutMs: (params.options?.timeout_secs ?? 8) * 1000,
        onEvent: params.onEvent,
      });
      return;
    }
    params.onEvent({ type: "stage", name: "running" });
    params.onEvent({
      type: "stderr",
      chunk: `当前环境无原生 ${params.language} 沙箱。请点击顶部「跨端伴侣」配对你的桌面端 DocRun，或改用 JavaScript（内置离线 Worker 免配置可跑）。\n`,
    });
    params.onEvent({
      type: "finished",
      exit_code: 1,
      elapsed_ms: 1,
      timed_out: false,
      cancelled: false,
    });
    return;
  }

  const channel = new Channel<RunEvent>();
  channel.onmessage = params.onEvent;

  await invoke("run_code", {
    runId: params.runId,
    language: params.language,
    code: params.code,
    options: params.options ?? {},
    onEvent: channel,
  });
}

export async function stopCodeRun(runId: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    if (stopEmbeddedRun(runId)) return true;
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        const resp = await fetch(
          `${companion.url.replace(/\/+$/, "")}/api/stop`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-DocRun-Token": companion.token,
            },
            body: JSON.stringify({ run_id: runId }),
          }
        );
        if (resp.ok) {
          const data = (await resp.json()) as { stopped?: boolean };
          return Boolean(data.stopped);
        }
      } catch {
        return false;
      }
    }
    return false;
  }
  return invoke<boolean>("stop_run", { runId });
}

export async function sendCodeStdin(
  runId: string,
  input: string
): Promise<boolean> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        const res = await companionApiFetch<{ sent?: boolean }>("/api/run/stdin", {
          run_id: runId,
          input,
          close: false,
        });
        return Boolean(res?.sent);
      } catch {
        return false;
      }
    }
    return false;
  }
  return invoke<boolean>("send_run_stdin", { runId, input });
}

export async function closeCodeStdin(runId: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    const companion = getCompanionClientConfig();
    if (companion) {
      try {
        const res = await companionApiFetch<{ closed?: boolean }>(
          "/api/run/stdin",
          { run_id: runId, input: "", close: true }
        );
        return Boolean(res?.closed);
      } catch {
        return false;
      }
    }
    return false;
  }
  return invoke<boolean>("close_run_stdin", { runId });
}

export async function listCustomRunners(): Promise<CustomRunnerFile[]> {
  if (!isTauriRuntime()) return [];
  return invoke<CustomRunnerFile[]>("list_custom_runners");
}

export async function saveCustomRunner(
  tomlContent: string
): Promise<CustomRunnerFile> {
  if (!isTauriRuntime()) {
    throw new Error("自定义 Runner 配置管理仅在桌面端/原生端可用");
  }
  return invoke<CustomRunnerFile>("save_custom_runner", { tomlContent });
}

export async function deleteCustomRunner(id: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("delete_custom_runner", { id });
}

import { getCachedSecret, SECRET_KEYS } from "./secureStore";

export interface AiProviderConfig {
  preset: "ollama" | "deepseek" | "openai" | "siliconflow" | "openrouter" | "custom";
  baseUrl: string;
  model: string;
  temperature: number;
}

export const AI_CONFIG_KEY = "docrun_ai_config_v1";

export const AI_PRESETS: Record<
  AiProviderConfig["preset"],
  { label: string; baseUrl: string; defaultModel: string; needKey: boolean }
> = {
  ollama: {
    label: "本地 Ollama（离线免费）",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5:7b",
    needKey: false,
  },
  deepseek: {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    needKey: true,
  },
  siliconflow: {
    label: "硅基流动 SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-72B-Instruct",
    needKey: true,
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    needKey: true,
  },
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-3.5-sonnet",
    needKey: true,
  },
  custom: {
    label: "自定义 OpenAI 兼容接口",
    baseUrl: "http://127.0.0.1:8000/v1",
    defaultModel: "default",
    needKey: false,
  },
};

export function loadAiConfig(): AiProviderConfig {
  try {
    const raw =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(AI_CONFIG_KEY)
        : null;
    if (raw) {
      const p = JSON.parse(raw) as Partial<AiProviderConfig>;
      const preset = p.preset && p.preset in AI_PRESETS ? p.preset : "ollama";
      return {
        preset,
        baseUrl: p.baseUrl || AI_PRESETS[preset].baseUrl,
        model: p.model || AI_PRESETS[preset].defaultModel,
        temperature:
          typeof p.temperature === "number" &&
          p.temperature >= 0 &&
          p.temperature <= 1.5
            ? p.temperature
            : 0.4,
      };
    }
  } catch {
    // ignore
  }
  return {
    preset: "ollama",
    baseUrl: AI_PRESETS.ollama.baseUrl,
    model: AI_PRESETS.ollama.defaultModel,
    temperature: 0.4,
  };
}

export function getAiApiKey(): string {
  return getCachedSecret(SECRET_KEYS.AI_API_KEY).trim();
}

/** Extract the first fenced code block from an AI diagnostic reply. */
export function extractFixedCodeBlock(markdown: string): string | null {
  const match = markdown.match(/```[^\r\n]*\r?\n([\s\S]*?)```/);
  if (!match) return null;
  return match[1].replace(/\r?\n$/, "");
}

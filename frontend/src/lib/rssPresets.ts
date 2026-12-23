// Default curated RSS feed catalog + dynamic remote sync from https://docrun.ink/rss/presets.json
// Sources:
//   - https://docrun.ink/rss (DocRun official edge RSS bridges)
//   - https://github.com/weekend-project-space/top-rss-list
//   - https://github.com/xiangyugongzuoliu/awesome-rss-feeds-list
//   - DocRun developer picks

import rawPresets from "./rssPresetsData.json";

export type RssPresetLang = "zh" | "en";

export interface RssPresetItem {
  title: string;
  url: string;
  tag: string;
  subtag?: string;
  lang: RssPresetLang;
}

export const DOCRUN_RSS_BRIDGE_PREFIX = "https://docrun.ink/rss/";
export const DOCRUN_RSS_PRESETS_URL = "https://docrun.ink/rss/presets.json";

const REMOTE_PRESETS_CACHE_KEY = "docrun_remote_rss_presets_v1";
const REMOTE_PRESETS_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export const RSS_PRESET_TAGS = [
  "全部",
  "全网热榜",
  "AI / 大模型",
  "科技开发",
  "产品设计",
  "新闻周刊",
  "财经商业",
  "思考随笔",
  "人文生活",
  "播客音频",
  "公众号聚合",
] as const;

export const CURATED_RSS_PRESETS: RssPresetItem[] =
  rawPresets as RssPresetItem[];

export function isDocRunRssBridgeUrl(url: string): boolean {
  return url.toLowerCase().startsWith(DOCRUN_RSS_BRIDGE_PREFIX);
}

function sanitizePresetItems(raw: unknown): RssPresetItem[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: RssPresetItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    const url = typeof obj.url === "string" ? obj.url.trim() : "";
    const tag = typeof obj.tag === "string" ? obj.tag.trim() : "";
    const lang = obj.lang === "en" ? "en" : obj.lang === "zh" ? "zh" : null;
    if (!title || !url.startsWith("http") || !tag || !lang) continue;
    const key = url.replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title,
      url,
      tag,
      subtag: typeof obj.subtag === "string" ? obj.subtag : undefined,
      lang,
    });
  }
  return out.length >= 20 ? out : null;
}

interface CachedRemotePresets {
  fetchedAt: number;
  bundledCount: number;
  items: RssPresetItem[];
}

export function getCachedRssPresets(): RssPresetItem[] {
  try {
    const raw = localStorage.getItem(REMOTE_PRESETS_CACHE_KEY);
    if (!raw) return CURATED_RSS_PRESETS;
    const parsed = JSON.parse(raw) as CachedRemotePresets;
    if (
      parsed &&
      Array.isArray(parsed.items) &&
      parsed.items.length >= CURATED_RSS_PRESETS.length &&
      parsed.bundledCount === CURATED_RSS_PRESETS.length
    ) {
      return parsed.items;
    }
  } catch {
    // ignore storage errors
  }
  return CURATED_RSS_PRESETS;
}

/**
 * Fetch the latest curated RSS preset directory from https://docrun.ink/rss/presets.json.
 * Falls back silently to the bundled catalog when offline.
 */
export async function fetchRemoteRssPresets(
  force = false
): Promise<{ items: RssPresetItem[]; updated: boolean; fromRemote: boolean }> {
  const fallback = getCachedRssPresets();
  try {
    if (!force) {
      const raw = localStorage.getItem(REMOTE_PRESETS_CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw) as CachedRemotePresets;
        if (
          cached &&
          cached.bundledCount === CURATED_RSS_PRESETS.length &&
          Date.now() - cached.fetchedAt < REMOTE_PRESETS_TTL_MS &&
          Array.isArray(cached.items) &&
          cached.items.length > 0
        ) {
          return { items: cached.items, updated: false, fromRemote: false };
        }
      }
    }

    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 8000);
    try {
      const resp = await fetch(DOCRUN_RSS_PRESETS_URL, {
        method: "GET",
        cache: force ? "no-cache" : "default",
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        return { items: fallback, updated: false, fromRemote: false };
      }
      const data = await resp.json();
      const cleaned = sanitizePresetItems(data);
      if (!cleaned) {
        return { items: fallback, updated: false, fromRemote: false };
      }
      try {
        const payload: CachedRemotePresets = {
          fetchedAt: Date.now(),
          bundledCount: CURATED_RSS_PRESETS.length,
          items: cleaned,
        };
        localStorage.setItem(REMOTE_PRESETS_CACHE_KEY, JSON.stringify(payload));
      } catch {
        // localStorage quota exceeded — still return in-memory remote list
      }
      return { items: cleaned, updated: true, fromRemote: true };
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    return { items: fallback, updated: false, fromRemote: false };
  }
}

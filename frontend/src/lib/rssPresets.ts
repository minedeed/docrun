// Default curated RSS feed catalog
// Sources:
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

export const RSS_PRESET_TAGS = [
  "全部",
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

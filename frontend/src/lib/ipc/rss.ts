import { invoke } from "@tauri-apps/api/core";
import {
  companionApiFetch,
  getCompanionClientConfig,
  isTauriRuntime,
} from "./transport";

export interface RssFeed {
  id: string;
  url: string;
  title: string;
  site_url: string | null;
  description: string | null;
  category: string | null;
  last_fetched_unix: number;
  last_error: string | null;
  unread_count: number;
}

export interface RssItem {
  id: string;
  feed_id: string;
  feed_title: string;
  title: string;
  link: string;
  author: string | null;
  published: string | null;
  published_unix: number;
  summary: string;
  content_html: string | null;
  is_read: boolean;
  is_starred?: boolean;
}

export interface RssState {
  feeds: RssFeed[];
  items: RssItem[];
}

export async function rssListState(): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/state");
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_list_state");
}

export async function rssSubscribe(
  url: string,
  category?: string
): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/subscribe", {
        url,
        category: category ?? null,
      });
      if (res) return res;
    }
    throw new Error("请连接桌面伴侣服务或在桌面/安卓端订阅 RSS");
  }
  return invoke<RssState>("rss_subscribe", {
    url,
    category: category ?? null,
  });
}

export async function rssRefreshAll(): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/refresh", {});
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_refresh_all");
}

export async function rssRefreshFeed(feedId: string): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/refresh", {
        feed_id: feedId,
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_refresh_feed", { feedId });
}

export async function rssUnsubscribe(feedId: string): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/unsubscribe", {
        feed_id: feedId,
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_unsubscribe", { feedId });
}

export async function rssMarkRead(params: {
  itemId?: string;
  feedId?: string;
  read: boolean;
}): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/mark-read", {
        item_id: params.itemId ?? null,
        feed_id: params.feedId ?? null,
        read: params.read,
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_mark_read", {
    itemId: params.itemId ?? null,
    feedId: params.feedId ?? null,
    read: params.read,
  });
}

export async function rssSetStarred(
  itemId: string,
  starred: boolean
): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/star", {
        item_id: itemId,
        starred,
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_set_starred", { itemId, starred });
}

export async function rssUpdateFeed(params: {
  feedId: string;
  title?: string;
  category?: string | null;
  updateCategory?: boolean;
}): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/update-feed", {
        feed_id: params.feedId,
        title: params.title ?? null,
        category: params.category ?? null,
        update_category: Boolean(params.updateCategory),
      });
      if (res) return res;
    }
    return { feeds: [], items: [] };
  }
  return invoke<RssState>("rss_update_feed", {
    feedId: params.feedId,
    title: params.title ?? null,
    category: params.category ?? null,
    updateCategory: Boolean(params.updateCategory),
  });
}

export async function rssImportOpml(opmlXml: string): Promise<RssState> {
  if (!isTauriRuntime()) {
    if (getCompanionClientConfig()) {
      const res = await companionApiFetch<RssState>("/api/rss/import-opml", {
        opml_xml: opmlXml,
      });
      if (res) return res;
    }
    throw new Error("请连接桌面伴侣服务或在桌面/安卓端导入 OPML");
  }
  return invoke<RssState>("rss_import_opml", { opmlXml });
}

export async function rssExportOpml(): Promise<string> {
  if (!isTauriRuntime()) {
    const cfg = getCompanionClientConfig();
    if (cfg) {
      const resp = await fetch(
        `${cfg.url.replace(/\/+$/, "")}/api/rss/export-opml`,
        { headers: { "X-DocRun-Token": cfg.token } }
      );
      if (resp.ok) return resp.text();
    }
    return "";
  }
  return invoke<string>("rss_export_opml");
}

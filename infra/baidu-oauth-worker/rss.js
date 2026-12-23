/**
 * DocRun Official RSS Bridge & Curated Directory (Cloudflare Worker module)
 *
 * Routes served under https://docrun.ink/rss*:
 *   - GET /rss                -> HTML catalog of all docrun.ink RSS bridges (1-click copy)
 *   - GET /rss/sources.json   -> Machine-readable JSON list of all live bridges
 *   - GET /rss/presets.json   -> Dynamic curated RSS presets catalog for DocRun clients
 *   - GET /rss/<slug>         -> Standard RSS 2.0 XML feed (cached at Cloudflare edge)
 *
 * Security:
 *   - Strict static slug whitelist (zero arbitrary URL proxying / zero SSRF).
 *   - Edge cached via Cloudflare Cache API (default 10 min TTL) so upstream APIs stay gentle.
 */

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";

const DEFAULT_CACHE_SECS = 600; // 10 minutes edge cache

function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeCdata(html) {
  return String(html ?? "").replace(/]]>/g, "]]]]><![CDATA[>");
}

function stripTags(html) {
  return String(html ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function toRfc2822(input) {
  if (input == null || input === "") return new Date().toUTCString();
  let d;
  if (typeof input === "number") {
    const ms = input < 1e12 ? input * 1000 : input;
    d = new Date(ms);
  } else if (/^\d{10,13}$/.test(String(input).trim())) {
    const n = Number(String(input).trim());
    d = new Date(n < 1e12 ? n * 1000 : n);
  } else {
    const raw = String(input).trim();
    // Handle China local timestamp "YYYY-MM-DD HH:MM:SS"
    const m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
    if (m) {
      d = new Date(
        `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}T${m[4].padStart(2, "0")}:${m[5].padStart(2, "0")}:${(m[6] || "00").padStart(2, "0")}+08:00`
      );
    } else {
      d = new Date(raw);
    }
  }
  return Number.isNaN(d.getTime()) ? new Date().toUTCString() : d.toUTCString();
}

async function fetchJson(url, opts = {}) {
  const { method = "GET", headers = {}, body = undefined, timeoutMs = 9000 } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method,
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "application/json, text/plain, */*",
        ...headers,
      },
      body: body != null && typeof body !== "string" ? JSON.stringify(body) : body,
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      throw new Error(`upstream HTTP ${resp.status}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, opts = {}) {
  const { headers = {}, timeoutMs = 9000 } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html, application/json, */*",
        ...headers,
      },
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      throw new Error(`upstream HTTP ${resp.status}`);
    }
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}

function buildImgHtml(src, text) {
  const parts = [];
  if (src) {
    const cleanSrc = String(src).startsWith("//") ? `https:${src}` : String(src).replace(/^http:\/\//, "https://");
    parts.push(`<p><img src="${escapeHtml(cleanSrc)}" referrerpolicy="no-referrer" /></p>`);
  }
  if (text) {
    parts.push(`<p>${escapeHtml(text)}</p>`);
  }
  return parts.join("");
}

function buildRssXml(meta, items, selfUrl) {
  const now = new Date().toUTCString();
  const itemsXml = items
    .filter((it) => it && it.title && it.link)
    .slice(0, 40)
    .map((it) => {
      const guid = it.guid || it.link;
      const authorTag = it.author ? `\n      <author>${escapeXml(it.author)}</author>` : "";
      const desc = it.descriptionHtml || (it.description ? `<p>${escapeHtml(it.description)}</p>` : "");
      return `    <item>
      <title><![CDATA[${safeCdata(it.title)}]]></title>
      <link>${escapeXml(it.link)}</link>
      <guid isPermaLink="false">${escapeXml(guid)}</guid>
      <pubDate>${escapeXml(toRfc2822(it.pubDate))}</pubDate>${authorTag}
      <description><![CDATA[${safeCdata(desc)}]]></description>
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title><![CDATA[${safeCdata(meta.title)}]]></title>
    <link>${escapeXml(meta.siteUrl)}</link>
    <description><![CDATA[${safeCdata(meta.description || meta.title)}]]></description>
    <language>zh-cn</language>
    <lastBuildDate>${escapeXml(now)}</lastBuildDate>
    <generator>DocRun RSS Bridge (https://docrun.ink/rss)</generator>
    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>`;
}

/**
 * All whitelisted DocRun RSS Bridge sources.
 * tag / subtag align directly with frontend/src/lib/rssPresets.ts RSS_PRESET_TAGS.
 */
export const RSS_SOURCES = {
  // === 热门社区 ===
  "zhihu-hot": {
    title: "知乎热榜",
    siteUrl: "https://www.zhihu.com/hot",
    description: "知乎全站实时热榜",
    tag: "人文生活",
    subtag: "热门社区",
    category: "热门社区",
    async fetch() {
      const json = await fetchJson("https://api.zhihu.com/topstory/hot-list?limit=30");
      return (json.data || []).map((entry) => {
        const t = entry.target || {};
        const qid = t.id || "";
        const link = qid ? `https://www.zhihu.com/question/${qid}` : t.url || "https://www.zhihu.com/hot";
        const img = entry.children?.[0]?.thumbnail || "";
        const excerpt = t.excerpt || entry.detail_text || "";
        const hot = entry.detail_text ? `[${entry.detail_text}] ` : "";
        return {
          guid: `zhihu-hot-${qid || t.title}`,
          title: t.title || "",
          link,
          descriptionHtml: buildImgHtml(img, `${hot}${excerpt}`),
          pubDate: t.created || Date.now(),
        };
      });
    },
  },

  "zhihu-daily": {
    title: "知乎日报",
    siteUrl: "https://daily.zhihu.com/",
    description: "知乎日报每日精选长文",
    tag: "人文生活",
    subtag: "热门社区",
    category: "热门社区",
    async fetch() {
      const html = await fetchText("https://daily.zhihu.com/");
      const re = /href="(\/story\/(\d+))"[^>]*>[\s\S]*?<img[^>]+src="([^"]+)"[\s\S]*?<span class="title">([^<]+)<\/span>/g;
      const seen = new Set();
      const items = [];
      let m;
      while ((m = re.exec(html)) !== null && items.length < 30) {
        const id = m[2];
        if (seen.has(id)) continue;
        seen.add(id);
        items.push({
          guid: `zhihu-daily-${id}`,
          title: m[4].trim(),
          link: `https://daily.zhihu.com${m[1]}`,
          descriptionHtml: buildImgHtml(m[3], m[4].trim()),
          pubDate: Date.now(),
        });
      }
      return items;
    },
  },

  "weibo-hot": {
    title: "微博热搜",
    siteUrl: "https://s.weibo.com/top/summary",
    description: "微博实时热搜榜",
    tag: "人文生活",
    subtag: "热门社区",
    category: "热门社区",
    async fetch() {
      const json = await fetchJson("https://weibo.com/ajax/side/hotSearch", {
        headers: { Referer: "https://weibo.com/" },
      });
      const list = json?.data?.realtime || [];
      return list
        .filter((it) => !it.is_ad && (it.word || it.note))
        .slice(0, 35)
        .map((it) => {
          const kw = it.word || it.note;
          const hot = it.num ? `热度 ${it.num}` : "";
          const badge = it.label_name ? `[${it.label_name}] ` : "";
          return {
            guid: `weibo-${kw}`,
            title: `${badge}${kw}`,
            link: `https://s.weibo.com/weibo?q=${encodeURIComponent(`#${kw}#`)}`,
            description: [hot, it.category].filter(Boolean).join(" · ") || kw,
            pubDate: Date.now(),
          };
        });
    },
  },

  "baidu-hot": {
    title: "百度热榜",
    siteUrl: "https://top.baidu.com/board?tab=realtime",
    description: "百度实时热搜榜单",
    tag: "新闻周刊",
    subtag: "新闻时政",
    category: "热门社区",
    async fetch() {
      const json = await fetchJson("https://top.baidu.com/api/board?platform=wise&tab=realtime");
      const rawCards = json?.data?.cards?.[0]?.content || [];
      const items = [];
      for (const group of rawCards) {
        for (const it of group?.content || []) {
          const title = it.word || it.query || "";
          if (!title) continue;
          items.push({
            guid: `baidu-${title}`,
            title,
            link: it.url || `https://www.baidu.com/s?wd=${encodeURIComponent(title)}`,
            descriptionHtml: buildImgHtml(it.img, it.desc || title),
            pubDate: Date.now(),
          });
        }
      }
      return items;
    },
  },

  "tieba-hot": {
    title: "贴吧热议",
    siteUrl: "https://tieba.baidu.com/hottopic/browse/topicList",
    description: "百度贴吧实时热议话题榜",
    tag: "人文生活",
    subtag: "热门社区",
    category: "热门社区",
    async fetch() {
      const json = await fetchJson("https://tieba.baidu.com/hottopic/browse/topicList");
      const list = json?.data?.bang_topic?.topic_list || [];
      return list.map((it) => ({
        guid: `tieba-${it.topic_id}`,
        title: it.topic_name || "",
        link: it.topic_url || `https://tieba.baidu.com/hottopic/browse/hottopic?topic_id=${it.topic_id}`,
        descriptionHtml: buildImgHtml(it.topic_pic, it.topic_desc || it.abstract || it.topic_name),
        pubDate: it.create_time || Date.now(),
      }));
    },
  },

  "douban-hot": {
    title: "豆瓣实时热门书影音",
    siteUrl: "https://www.douban.com/",
    description: "豆瓣实时热门影视与书影音榜单",
    tag: "人文生活",
    subtag: "生活 / 文化",
    category: "热门社区",
    async fetch() {
      const json = await fetchJson(
        "https://m.douban.com/rexxar/api/v2/subject_collection/subject_real_time_hotest/items?start=0&count=25",
        { headers: { Referer: "https://m.douban.com/", "User-Agent": MOBILE_UA } }
      );
      return (json.subject_collection_items || []).map((it) => {
        const rating = it.rating?.value ? `豆瓣 ${it.rating.value} 分` : "";
        const link = it.id
          ? `https://movie.douban.com/subject/${it.id}/`
          : it.url || "https://www.douban.com/";
        return {
          guid: `douban-hot-${it.id}`,
          title: `${it.title}${rating ? ` (${rating})` : ""}`,
          link,
          descriptionHtml: buildImgHtml(
            it.cover?.url || it.pic?.normal,
            [it.type_name, it.card_subtitle || it.info, rating].filter(Boolean).join(" · ")
          ),
          pubDate: Date.now(),
        };
      });
    },
  },

  "douban-movie": {
    title: "豆瓣热门电影",
    siteUrl: "https://movie.douban.com/",
    description: "豆瓣实时热门电影榜",
    tag: "人文生活",
    subtag: "生活 / 文化",
    category: "热门社区",
    async fetch() {
      const json = await fetchJson(
        "https://m.douban.com/rexxar/api/v2/subject_collection/movie_real_time_hotest/items?start=0&count=25",
        { headers: { Referer: "https://m.douban.com/", "User-Agent": MOBILE_UA } }
      );
      return (json.subject_collection_items || []).map((it) => {
        const rating = it.rating?.value ? `豆瓣 ${it.rating.value} 分` : "";
        return {
          guid: `douban-movie-${it.id}`,
          title: `${it.title}${rating ? ` (${rating})` : ""}`,
          link: `https://movie.douban.com/subject/${it.id}/`,
          descriptionHtml: buildImgHtml(
            it.cover?.url || it.pic?.normal,
            [it.card_subtitle || it.info, rating].filter(Boolean).join(" · ")
          ),
          pubDate: Date.now(),
        };
      });
    },
  },

  "hupu-bxj": {
    title: "虎扑步行街",
    siteUrl: "https://bbs.hupu.com/all-gambia",
    description: "虎扑步行街热门帖子",
    tag: "人文生活",
    subtag: "热门社区",
    category: "热门社区",
    async fetch() {
      const json = await fetchJson("https://m.hupu.com/api/v2/bbs/topicThreads?topicId=1&page=1", {
        headers: { Referer: "https://m.hupu.com/", "User-Agent": MOBILE_UA },
      });
      return (json?.data?.topicThreads || []).map((it) => ({
        guid: `hupu-bxj-${it.tid}`,
        title: it.title || "",
        link: `https://bbs.hupu.com/${it.tid}.html`,
        author: it.username || "",
        description: `作者：${it.username || "JR"} · ${it.replies || 0} 回复 · ${it.recommendNum || 0} 亮`,
        pubDate: Date.now(),
      }));
    },
  },

  // === IT科技 ===
  "36kr-hot": {
    title: "36氪热榜",
    siteUrl: "https://36kr.com/hot-list/catalog",
    description: "36氪 24 小时商业科技热门文章",
    tag: "产品设计",
    subtag: "效率数码",
    category: "IT科技",
    async fetch() {
      const json = await fetchJson("https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot", {
        method: "POST",
        headers: { "Content-Type": "application/json", Referer: "https://36kr.com/" },
        body: { partner_id: "wap", param: { siteId: 1, platformId: 2 } },
      });
      return (json?.data?.hotRankList || []).map((it) => {
        const m = it.templateMaterial || {};
        const id = it.itemId || m.itemId;
        return {
          guid: `36kr-hot-${id}`,
          title: m.widgetTitle || "",
          link: `https://36kr.com/p/${id}`,
          author: m.authorName || "36氪",
          descriptionHtml: buildImgHtml(
            m.widgetImage,
            [m.authorName, m.statRead ? `阅读 ${m.statRead}` : "", m.statFormat].filter(Boolean).join(" · ")
          ),
          pubDate: m.publishTime || Date.now(),
        };
      });
    },
  },

  "36kr-chuhai": {
    title: "36氪出海",
    siteUrl: "https://letschuhai.com/",
    description: "36氪出海最新全球化商业报道",
    tag: "财经商业",
    subtag: "财经商业",
    category: "IT科技",
    async fetch() {
      const list = await fetchJson("https://letschuhai.com/wp-json/wp/v2/posts?per_page=25");
      return (Array.isArray(list) ? list : []).map((it) => ({
        guid: `36kr-chuhai-${it.id}`,
        title: stripTags(it.title?.rendered || ""),
        link: it.link || `https://letschuhai.com/${it.slug || ""}`,
        descriptionHtml: it.excerpt?.rendered || it.content?.rendered || "",
        pubDate: it.date_gmt ? `${it.date_gmt}Z` : it.date || Date.now(),
      }));
    },
  },

  geekpark: {
    title: "极客公园",
    siteUrl: "https://www.geekpark.net/",
    description: "极客公园最新科技与产品深度报道",
    tag: "科技开发",
    subtag: "科技与开发",
    category: "IT科技",
    async fetch() {
      const json = await fetchJson("https://mainssl.geekpark.net/api/v2?page=1");
      return (json.homepage_posts || [])
        .map((w) => w.post)
        .filter(Boolean)
        .map((p) => ({
          guid: `geekpark-${p.id}`,
          title: p.title || "",
          link: `https://www.geekpark.net/news/${p.id}`,
          author: p.authors?.[0]?.nickname || "极客公园",
          descriptionHtml: buildImgHtml(p.cover_url, p.abstract || p.title),
          pubDate: p.published_timestamp || p.published_at || Date.now(),
        }));
    },
  },

  guokr: {
    title: "果壳网",
    siteUrl: "https://www.guokr.com/",
    description: "果壳网泛科技与科普精选文章",
    tag: "人文生活",
    subtag: "生活 / 文化",
    category: "IT科技",
    async fetch() {
      const list = await fetchJson("https://www.guokr.com/beta/proxy/science_api/articles?limit=25&offset=0");
      return (Array.isArray(list) ? list : []).map((it) => ({
        guid: `guokr-${it.id}`,
        title: it.title || "",
        link: `https://www.guokr.com/article/${it.id}/`,
        author: it.author?.nickname || "果壳",
        descriptionHtml: buildImgHtml(it.small_image || it.image, it.summary || it.title),
        pubDate: it.date_published || it.date_created || Date.now(),
      }));
    },
  },

  "sspai-hot": {
    title: "少数派热门",
    siteUrl: "https://sspai.com/",
    description: "少数派热门效率与数字生活文章",
    tag: "产品设计",
    subtag: "效率数码",
    category: "IT科技",
    async fetch() {
      const json = await fetchJson(
        "https://sspai.com/api/v1/article/tag/page/get?limit=25&tag=%E7%83%AD%E9%97%A8%E6%96%87%E7%AB%A0"
      );
      return (json.data || []).map((it) => ({
        guid: `sspai-hot-${it.id}`,
        title: it.title || "",
        link: `https://sspai.com/post/${it.id}`,
        author: it.author?.nickname || "少数派",
        descriptionHtml: buildImgHtml(
          it.banner ? `https://cdn.sspai.com/${it.banner}` : "",
          it.summary || it.title
        ),
        pubDate: it.released_time || Date.now(),
      }));
    },
  },

  // === 程序员聚集地 ===
  "juejin-hot": {
    title: "掘金热榜",
    siteUrl: "https://juejin.cn/hot/articles",
    description: "稀土掘金全站热门技术文章榜",
    tag: "科技开发",
    subtag: "科技与开发",
    category: "程序员聚集地",
    async fetch() {
      return fetchJuejinRank("1");
    },
  },

  "juejin-frontend": {
    title: "掘金 · 前端",
    siteUrl: "https://juejin.cn/hot/articles/6809637767543259144",
    description: "稀土掘金前端热门文章榜",
    tag: "科技开发",
    subtag: "Web 前端",
    category: "程序员聚集地",
    async fetch() {
      return fetchJuejinRank("6809637767543259144");
    },
  },

  "juejin-backend": {
    title: "掘金 · 后端",
    siteUrl: "https://juejin.cn/hot/articles/6809637769959178254",
    description: "稀土掘金后端热门文章榜",
    tag: "科技开发",
    subtag: "后端 / 系统",
    category: "程序员聚集地",
    async fetch() {
      return fetchJuejinRank("6809637769959178254");
    },
  },

  "juejin-ai": {
    title: "掘金 · AI 编程",
    siteUrl: "https://juejin.cn/hot/articles/7717586684593831946",
    description: "稀土掘金 AI 编程热门文章榜",
    tag: "AI / 大模型",
    subtag: "AI 工具 / Agent",
    category: "程序员聚集地",
    async fetch() {
      return fetchJuejinRank("7717586684593831946");
    },
  },

  "v2ex-hot": {
    title: "V2EX 最热主题（直连）",
    siteUrl: "https://www.v2ex.com/?tab=hot",
    description: "V2EX 社区热门技术讨论（经 docrun.ink 边缘缓存，国内可直连）",
    tag: "科技开发",
    subtag: "科技与开发",
    category: "程序员聚集地",
    async fetch() {
      const list = await fetchJson("https://www.v2ex.com/api/topics/hot.json");
      return (Array.isArray(list) ? list : []).map((it) => ({
        guid: `v2ex-${it.id}`,
        title: it.title || "",
        link: it.url || `https://www.v2ex.com/t/${it.id}`,
        author: it.member?.username || "",
        descriptionHtml: it.content_rendered || `<p>${escapeHtml(it.content || it.node?.title || "")}</p>`,
        pubDate: it.last_modified || it.created || Date.now(),
      }));
    },
  },

  hackernews: {
    title: "Hacker News 热门（直连）",
    siteUrl: "https://news.ycombinator.com/",
    description: "Hacker News 首页热门科技讨论",
    tag: "科技开发",
    subtag: "科技与开发",
    category: "程序员聚集地",
    async fetch() {
      const json = await fetchJson("https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30");
      return (json.hits || []).map((it) => {
        const hnUrl = `https://news.ycombinator.com/item?id=${it.objectID}`;
        const link = it.url || hnUrl;
        return {
          guid: `hn-${it.objectID}`,
          title: it.title || "",
          link,
          author: it.author || "",
          descriptionHtml: `<p>${it.points || 0} points · ${it.num_comments || 0} comments · <a href="${escapeHtml(hnUrl)}">HN Discussion</a></p>`,
          pubDate: it.created_at_i || it.created_at || Date.now(),
        };
      });
    },
  },

  // === 新闻资讯 ===
  thepaper: {
    title: "澎湃新闻热榜",
    siteUrl: "https://www.thepaper.cn/",
    description: "澎湃新闻实时热门报道",
    tag: "新闻周刊",
    subtag: "新闻时政",
    category: "新闻资讯",
    async fetch() {
      const json = await fetchJson("https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar");
      return (json?.data?.hotNews || []).map((it) => ({
        guid: `thepaper-${it.contId}`,
        title: it.name || "",
        link: `https://www.thepaper.cn/newsDetail_forward_${it.contId}`,
        author: it.trackAuthor || it.nodeInfo?.name || "澎湃新闻",
        descriptionHtml: buildImgHtml(
          it.pic,
          [it.nodeInfo?.name, it.praiseTimes ? `${it.praiseTimes} 赞` : ""].filter(Boolean).join(" · ")
        ),
        pubDate: it.pubTimeLong || it.publishTime || Date.now(),
      }));
    },
  },

  toutiao: {
    title: "今日头条热榜",
    siteUrl: "https://www.toutiao.com/",
    description: "今日头条实时热榜",
    tag: "新闻周刊",
    subtag: "新闻时政",
    category: "新闻资讯",
    async fetch() {
      const json = await fetchJson("https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc");
      return (json.data || []).map((it) => ({
        guid: `toutiao-${it.ClusterIdStr || it.ClusterId}`,
        title: it.Title || "",
        link: it.Url || `https://www.toutiao.com/trending/${it.ClusterIdStr || it.ClusterId}/`,
        descriptionHtml: buildImgHtml(
          it.Image?.url,
          [it.LabelDesc || it.Label, it.HotValue ? `热度 ${it.HotValue}` : ""].filter(Boolean).join(" · ")
        ),
        pubDate: Date.now(),
      }));
    },
  },

  "qq-news": {
    title: "腾讯新闻热榜",
    siteUrl: "https://news.qq.com/",
    description: "腾讯新闻热点排行榜",
    tag: "新闻周刊",
    subtag: "新闻时政",
    category: "新闻资讯",
    async fetch() {
      const json = await fetchJson("https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=30");
      const list = json?.idlist?.[0]?.newslist || [];
      return list
        .filter((it) => it.articletype !== "560" && it.title)
        .map((it) => ({
          guid: `qqnews-${it.id}`,
          title: it.title || it.longtitle || "",
          link: it.surl || it.url || `https://new.qq.com/rain/a/${it.id}`,
          author: it.chlname || "腾讯新闻",
          descriptionHtml: buildImgHtml(it.thumbnails?.[0] || it.miniProShareImage, it.abstract || it.title),
          pubDate: it.timestamp || it.time || Date.now(),
        }));
    },
  },

  "netease-news": {
    title: "网易新闻热榜",
    siteUrl: "https://news.163.com/",
    description: "网易新闻实时热门资讯",
    tag: "新闻周刊",
    subtag: "新闻时政",
    category: "新闻资讯",
    async fetch() {
      const json = await fetchJson("https://m.163.com/fe/api/hot/news/flow");
      return (json?.data?.list || []).map((it) => ({
        guid: `netease-${it.docid || it.title}`,
        title: it.title || "",
        link: it.url || `https://www.163.com/dy/article/${it.docid}.html`,
        author: it.source || "网易新闻",
        descriptionHtml: buildImgHtml(it.imgsrc, `${it.source || "网易新闻"} · ${it.title || ""}`),
        pubDate: it.publishTime || it.ptime || Date.now(),
      }));
    },
  },

  "sina-hot": {
    title: "新浪热榜",
    siteUrl: "https://news.sina.com.cn/",
    description: "新浪新闻全站热搜榜",
    tag: "新闻周刊",
    subtag: "新闻时政",
    category: "新闻资讯",
    async fetch() {
      const json = await fetchJson(
        "https://newsapp.sina.cn/api/hotlist?newsId=HB-1-snhs%2Ftop_news_list-all"
      );
      return (json?.data?.hotList || []).map((it) => {
        const info = it.info || {};
        const base = it.base?.base || {};
        return {
          guid: `sina-${base.uniqueId || info.title}`,
          title: info.title || "",
          link: base.url || `https://so.sina.cn/search/list.d.html?keyword=${encodeURIComponent(info.title || "")}`,
          description: info.hotValue ? `热度 ${info.hotValue}` : info.title || "",
          pubDate: Date.now(),
        };
      });
    },
  },

  huanqiu: {
    title: "环球网国际",
    siteUrl: "https://world.huanqiu.com/",
    description: "环球网最新国际新闻",
    tag: "新闻周刊",
    subtag: "新闻时政",
    category: "新闻资讯",
    async fetch() {
      const json = await fetchJson(
        "https://world.huanqiu.com/api/list?node=%22/e3pmh22ph/e3pmh2398%22&offset=0&limit=25"
      );
      return (json.list || [])
        .filter((it) => it && it.title)
        .map((it) => ({
          guid: `huanqiu-${it.aid}`,
          title: it.title || "",
          link: `https://world.huanqiu.com/article/${it.aid}`,
          author: it.source?.name || "环球网",
          description: it.summary || it.title || "",
          pubDate: it.ctime || Date.now(),
        }));
    },
  },

  "cctv-news": {
    title: "央视新闻",
    siteUrl: "https://news.cctv.com/",
    description: "央视网实时要闻与滚动新闻",
    tag: "新闻周刊",
    subtag: "新闻时政",
    category: "新闻资讯",
    async fetch() {
      const text = await fetchText(
        "https://news.cctv.com/2019/07/gaiban/cmsdatainterface/page/news_1.jsonp?cb=news"
      );
      const cleaned = text.trim().replace(/^news\(/, "").replace(/\);?$/, "");
      const json = JSON.parse(cleaned);
      return (json?.data?.list || []).map((it) => ({
        guid: `cctv-${it.id}`,
        title: it.title || "",
        link: it.url || "https://news.cctv.com/",
        descriptionHtml: buildImgHtml(it.image, it.brief || it.title),
        pubDate: it.focus_date || Date.now(),
      }));
    },
  },

  // === 视频平台 ===
  "acfun-rank": {
    title: "A站全站日榜",
    siteUrl: "https://www.acfun.cn/rank/list/",
    description: "AcFun 全站热门视频日榜",
    tag: "人文生活",
    subtag: "热门社区",
    category: "视频平台",
    async fetch() {
      const json = await fetchJson(
        "https://www.acfun.cn/rest/pc-direct/rank/channel?channelId=&subChannelId=&rankLimit=25&rankPeriod=DAY",
        { headers: { Referer: "https://www.acfun.cn/" } }
      );
      return (json.rankList || []).map((it) => ({
        guid: `acfun-${it.dougaId || it.contentId}`,
        title: it.contentTitle || it.title || "",
        link: `https://www.acfun.cn/v/ac${it.dougaId || it.contentId}`,
        author: it.userName || "",
        descriptionHtml: buildImgHtml(
          it.videoCover || it.coverUrl,
          `${it.userName ? `UP主：${it.userName} · ` : ""}${it.channelName || ""} ${it.contentDesc || ""}`.trim()
        ),
        pubDate: it.contributeTime || it.createTimeMillis || Date.now(),
      }));
    },
  },

  "douyin-hot": {
    title: "抖音热榜",
    siteUrl: "https://www.douyin.com/hot",
    description: "抖音实时热点榜",
    tag: "人文生活",
    subtag: "热门社区",
    category: "视频平台",
    async fetch() {
      const json = await fetchJson("https://aweme.snssdk.com/aweme/v1/hot/search/list/");
      return (json?.data?.word_list || []).slice(0, 30).map((it) => ({
        guid: `douyin-${it.sentence_id || it.word}`,
        title: it.word || "",
        link: `https://www.douyin.com/hot/${it.sentence_id || ""}`,
        descriptionHtml: buildImgHtml(
          it.word_cover?.url_list?.[0],
          it.hot_value ? `热度 ${it.hot_value}` : it.word
        ),
        pubDate: it.event_time || Date.now(),
      }));
    },
  },

  // === 购物 / 游戏 / 体育 ===
  "smzdm-hot": {
    title: "什么值得买热门",
    siteUrl: "https://www.smzdm.com/",
    description: "什么值得买首页精选好价与好物",
    tag: "人文生活",
    subtag: "生活 / 文化",
    category: "购物平台",
    async fetch() {
      const json = await fetchJson("https://www.smzdm.com/homepage/json_more?p=1", {
        headers: { Referer: "https://www.smzdm.com/" },
      });
      return (json.data || []).slice(0, 30).map((it) => {
        const price = it.article_price ? ` 【${it.article_price}】` : "";
        return {
          guid: `smzdm-${it.article_id}`,
          title: `${it.article_title || ""}${price}`,
          link: it.article_url || `https://www.smzdm.com/p/${it.article_id}/`,
          author: it.article_mall || it.article_referrals || "什么值得买",
          descriptionHtml: buildImgHtml(
            it.article_pic,
            stripTags(it.article_content_all || it.article_content || it.article_title)
          ),
          pubDate: Date.now(),
        };
      });
    },
  },

  "epic-free": {
    title: "游戏喜加一 (Epic 免费游戏)",
    siteUrl: "https://store.epicgames.com/zh-CN/free-games",
    description: "Epic Games Store 本周及即将限免游戏",
    tag: "人文生活",
    subtag: "生活 / 文化",
    category: "游戏资讯",
    async fetch() {
      const json = await fetchJson(
        "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN"
      );
      const elems = json?.data?.Catalog?.searchStore?.elements || [];
      return elems
        .filter((el) => el.title)
        .map((el) => {
          const slug =
            el.catalogNs?.mappings?.[0]?.pageSlug ||
            el.offerMappings?.[0]?.pageSlug ||
            el.productSlug ||
            "";
          const link = slug
            ? `https://store.epicgames.com/zh-CN/p/${slug.replace(/\/home$/, "")}`
            : "https://store.epicgames.com/zh-CN/free-games";
          const img = el.keyImages?.find((i) => i.type === "OfferImageWide")?.url || el.keyImages?.[0]?.url || "";
          const activePromo = el.promotions?.promotionalOffers?.[0]?.promotionalOffers?.[0];
          const upcomingPromo = el.promotions?.upcomingPromotionalOffers?.[0]?.promotionalOffers?.[0];
          const status = activePromo
            ? `【正在免费】截止 ${activePromo.endDate}`
            : upcomingPromo
              ? `【即将免费】${upcomingPromo.startDate} ~ ${upcomingPromo.endDate}`
              : "限免信息";
          return {
            guid: `epic-${el.id}`,
            title: `${el.title} · ${activePromo ? "正在限免" : upcomingPromo ? "即将限免" : "免费"}`,
            link,
            descriptionHtml: buildImgHtml(img, `${status}\n${el.description || ""}`),
            pubDate: el.effectiveDate || Date.now(),
          };
        });
    },
  },

  "hupu-nba": {
    title: "虎扑 NBA 热帖",
    siteUrl: "https://bbs.hupu.com/nba-hot",
    description: "虎扑篮球场 NBA 热门讨论帖",
    tag: "人文生活",
    subtag: "热门社区",
    category: "体育资讯",
    async fetch() {
      const html = await fetchText("https://bbs.hupu.com/nba-hot", {
        headers: { Referer: "https://bbs.hupu.com/" },
      });
      const re = /href="\/(\d+\.html)"[^>]*>([^<]{4,120})</g;
      const seen = new Set();
      const items = [];
      let m;
      while ((m = re.exec(html)) !== null && items.length < 30) {
        const tid = m[1];
        const title = m[2].trim();
        if (!title || seen.has(tid)) continue;
        seen.add(tid);
        items.push({
          guid: `hupu-nba-${tid}`,
          title,
          link: `https://bbs.hupu.com/${tid}`,
          description: title,
          pubDate: Date.now(),
        });
      }
      return items;
    },
  },

  // === 财经信息 ===
  "cls-telegraph": {
    title: "财联社电报",
    siteUrl: "https://www.cls.cn/telegraph",
    description: "财联社 7×24 实时财经快讯电报",
    tag: "财经商业",
    subtag: "财经商业",
    category: "财经信息",
    async fetch() {
      const json = await fetchJson(
        "https://www.cls.cn/v1/roll/get_roll_list?app=CailianpressWeb&category=&last_time=&os=web&rn=25&sign=ba8016ee68b1c3182a5bb1cb781b85ee&sv=8.4.6",
        { headers: { Referer: "https://www.cls.cn/telegraph" }, timeoutMs: 15000 }
      );
      return (json?.data?.roll_data || []).map((it) => {
        const rawTitle = (it.title || "").trim();
        const body = (it.content || it.brief || "").trim();
        const title = rawTitle || body.slice(0, 60);
        return {
          guid: `cls-tele-${it.id}`,
          title,
          link: `https://www.cls.cn/detail/${it.id}`,
          description: body || title,
          pubDate: it.ctime || Date.now(),
        };
      });
    },
  },

  "cls-hot": {
    title: "财联社热门",
    siteUrl: "https://www.cls.cn/",
    description: "财联社热门深度与市场要闻",
    tag: "财经商业",
    subtag: "财经商业",
    category: "财经信息",
    async fetch() {
      const json = await fetchJson(
        "https://www.cls.cn/v2/article/hot/list?app=CailianpressWeb&os=web&sign=9f8797a1f4de66c2370f7a03990d2737&sv=8.4.6",
        { headers: { Referer: "https://www.cls.cn/" } }
      );
      return (json.data || []).map((it) => ({
        guid: `cls-hot-${it.id}`,
        title: it.title || "",
        link: `https://www.cls.cn/detail/${it.id}`,
        description: it.brief || it.title || "",
        pubDate: it.ctime || Date.now(),
      }));
    },
  },

  "wallstreetcn-live": {
    title: "华尔街见闻快讯",
    siteUrl: "https://wallstreetcn.com/live/global",
    description: "华尔街见闻 7×24 全球宏观与金融快讯",
    tag: "财经商业",
    subtag: "财经商业",
    category: "财经信息",
    async fetch() {
      const json = await fetchJson(
        "https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=30"
      );
      return (json?.data?.items || []).map((it) => {
        const title = (it.title || "").trim() || stripTags(it.content_text || it.content || "").slice(0, 64);
        return {
          guid: `wscn-live-${it.id}`,
          title,
          link: it.uri || `https://wallstreetcn.com/livenews/${it.id}`,
          author: it.author?.display_name || "华尔街见闻",
          descriptionHtml: it.content || `<p>${escapeHtml(it.content_text || title)}</p>`,
          pubDate: it.display_time || Date.now(),
        };
      });
    },
  },

  "wallstreetcn-hot": {
    title: "华尔街见闻热榜",
    siteUrl: "https://wallstreetcn.com/",
    description: "华尔街见闻每日热门文章排行",
    tag: "财经商业",
    subtag: "财经商业",
    category: "财经信息",
    async fetch() {
      const json = await fetchJson(
        "https://api-one-wscn.awtmt.com/apiv1/content/articles/hot?period=day"
      );
      return (json?.data?.day_items || []).map((it) => ({
        guid: `wscn-hot-${it.id}`,
        title: it.title || "",
        link: it.uri || `https://wallstreetcn.com/articles/${it.id}`,
        description: it.pageviews ? `阅读 ${it.pageviews}` : it.title || "",
        pubDate: it.display_time || Date.now(),
      }));
    },
  },
};

async function fetchJuejinRank(categoryId) {
  const json = await fetchJson(
    `https://api.juejin.cn/content_api/v1/content/article_rank?category_id=${encodeURIComponent(categoryId)}&type=hot`
  );
  return (json.data || []).slice(0, 30).map((it) => {
    const c = it.content || {};
    const author = it.author?.name || "";
    const hot = it.content_counter?.hot_rank ? `热度 ${it.content_counter.hot_rank}` : "";
    return {
      guid: `juejin-${c.content_id}`,
      title: c.title || "",
      link: `https://juejin.cn/post/${c.content_id}`,
      author,
      description: [author ? `作者：${author}` : "", hot, c.brief].filter(Boolean).join(" · ") || c.title || "",
      pubDate: Date.now(),
    };
  });
}

function renderCatalogHtml(origin) {
  const groups = new Map();
  for (const [slug, src] of Object.entries(RSS_SOURCES)) {
    const cat = src.category || src.tag;
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push({ slug, ...src });
  }

  let sectionsHtml = "";
  for (const [cat, list] of groups.entries()) {
    const cards = list
      .map((s) => {
        const feedUrl = `${origin}/rss/${s.slug}`;
        return `<div class="card">
          <div class="meta">
            <div class="title">${escapeHtml(s.title)}</div>
            <div class="desc">${escapeHtml(s.description)}</div>
            <code class="url">${escapeHtml(feedUrl)}</code>
          </div>
          <div class="actions">
            <button type="button" onclick="copyUrl('${escapeHtml(feedUrl)}', this)">复制</button>
            <a href="${escapeHtml(feedUrl)}" target="_blank" rel="noopener">XML</a>
          </div>
        </div>`;
      })
      .join("\n");
    sectionsHtml += `<section><h2>${escapeHtml(cat)} (${list.length})</h2><div class="grid">${cards}</div></section>`;
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DocRun RSS 热榜订阅服务 — docrun.ink</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans CJK SC", sans-serif; background: #0b1120; color: #e2e8f0; line-height: 1.5; }
    .wrap { max-width: 1040px; margin: 0 auto; padding: 32px 20px 64px; }
    header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 12px; border-bottom: 1px solid #1e293b; padding-bottom: 18px; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 22px; color: #f8fafc; }
    .sub { color: #94a3b8; font-size: 13px; margin-top: 6px; }
    .pill { font-size: 12px; color: #38bdf8; text-decoration: none; border: 1px solid #1e3a5f; padding: 5px 10px; border-radius: 999px; background: rgba(56,189,248,0.08); }
    section { margin-bottom: 28px; }
    h2 { font-size: 15px; color: #93c5fd; margin: 0 0 12px; font-weight: 600; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
    .card { background: #111827; border: 1px solid #1f2937; border-radius: 10px; padding: 12px 14px; display: flex; justify-content: space-between; gap: 10px; align-items: center; }
    .meta { min-width: 0; flex: 1; }
    .title { font-size: 14px; font-weight: 600; color: #f1f5f9; }
    .desc { font-size: 12px; color: #94a3b8; margin: 2px 0 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .url { display: block; font-size: 11px; color: #38bdf8; background: #0f172a; padding: 3px 6px; border-radius: 5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .actions { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
    button, .actions a { font-size: 12px; padding: 5px 10px; border-radius: 6px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; cursor: pointer; text-decoration: none; text-align: center; }
    button:hover, .actions a:hover { border-color: #38bdf8; color: #38bdf8; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>DocRun 官方 RSS 订阅桥 (${Object.keys(RSS_SOURCES).length} 源)</h1>
        <div class="sub">标准 RSS 2.0 XML · 边缘缓存 10 分钟 · 可直接粘贴到 DocRun 或任意 RSS 阅读器</div>
      </div>
      <div style="display:flex;gap:8px;">
        <a class="pill" href="/rss/sources.json">sources.json</a>
        <a class="pill" href="/rss/presets.json">presets.json</a>
        <a class="pill" href="/">返回官网</a>
      </div>
    </header>
    ${sectionsHtml}
  </div>
  <script>
    function copyUrl(url, btn) {
      navigator.clipboard.writeText(url).then(() => {
        const old = btn.textContent;
        btn.textContent = "已复制";
        setTimeout(() => { btn.textContent = old; }, 1200);
      });
    }
  </script>
</body>
</html>`;
}

export async function handleRssRequest(request, url, presetsJsonText) {
  const path = url.pathname.replace(/\/+$/, "");

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" },
    });
  }

  // 1. HTML directory page: GET /rss
  if (path === "/rss") {
    const html = renderCatalogHtml(url.origin);
    return new Response(request.method === "HEAD" ? null : html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=300",
      },
    });
  }

  // 2. Machine-readable list of bridge sources: GET /rss/sources.json
  if (path === "/rss/sources.json") {
    const list = Object.entries(RSS_SOURCES).map(([slug, src]) => ({
      slug,
      title: src.title,
      url: `${url.origin}/rss/${slug}`,
      siteUrl: src.siteUrl,
      description: src.description,
      tag: src.tag,
      subtag: src.subtag,
      category: src.category,
      lang: "zh",
    }));
    return new Response(request.method === "HEAD" ? null : JSON.stringify(list), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=600",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  // 3. Full curated presets catalog for DocRun dynamic refresh: GET /rss/presets.json
  if (path === "/rss/presets.json") {
    return new Response(request.method === "HEAD" ? null : presetsJsonText || "[]", {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=1800",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  // 4. Individual RSS 2.0 XML feed: GET /rss/<slug> (also accept optional .xml suffix)
  const slugRaw = path.slice("/rss/".length).replace(/\.xml$/i, "").toLowerCase();
  const source = RSS_SOURCES[slugRaw];
  if (!source) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "unknown_rss_source",
        available_url: `${url.origin}/rss/sources.json`,
      }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  }

  // Edge cache check (skip if ?nocache=1 for diagnostics)
  const skipCache = url.searchParams.get("nocache") === "1";
  const cacheKey = new Request(`${url.origin}/rss/${slugRaw}`, { method: "GET" });
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (!skipCache && cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return request.method === "HEAD"
        ? new Response(null, { status: cached.status, headers: cached.headers })
        : cached;
    }
  }

  try {
    const items = await source.fetch();
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error("upstream returned 0 items");
    }
    const xml = buildRssXml(source, items, `${url.origin}/rss/${slugRaw}`);
    const response = new Response(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/rss+xml; charset=utf-8",
        "Cache-Control": `public, max-age=${DEFAULT_CACHE_SECS}, s-maxage=${DEFAULT_CACHE_SECS}`,
        "Access-Control-Allow-Origin": "*",
        "X-DocRun-RSS-Count": String(Math.min(items.length, 40)),
      },
    });
    if (!skipCache && cache) {
      await cache.put(cacheKey, response.clone());
    }
    return request.method === "HEAD"
      ? new Response(null, { status: 200, headers: response.headers })
      : response;
  } catch (err) {
    return new Response(
      JSON.stringify({
        ok: false,
        source: slugRaw,
        error: err instanceof Error ? err.message : String(err),
      }),
      {
        status: 502,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  }
}

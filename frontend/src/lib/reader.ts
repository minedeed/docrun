import { Readability } from "@mozilla/readability";
import DOMPurify from "dompurify";
import type { HighlightAnnotation, LoadedArticle } from "./ipc";
import { htmlToMarkdown } from "./markdown";

export interface ReaderHeading {
  level: number;
  text: string;
  index: number;
}

/**
 * Extract h1–h3 headings from cleaned article HTML for the Reader's standalone TOC.
 */
export function extractArticleHeadings(cleanHtml: string): ReaderHeading[] {
  if (typeof DOMParser === "undefined") return [];
  const doc = new DOMParser().parseFromString(cleanHtml, "text/html");
  const out: ReaderHeading[] = [];
  doc.querySelectorAll("h1, h2, h3").forEach((el) => {
    const text = el.textContent?.trim() ?? "";
    if (!text) return;
    const level = Number(el.tagName.slice(1)) || 2;
    out.push({ level, text, index: out.length });
  });
  return out;
}

export function makeArticleSlug(title: string): string {
  return (
    title
      .replace(/[\\/:*?"<>|#[\]]+/g, "-")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64) || "clipped-article"
  );
}

/**
 * Extract all unique remote `http(s)://` image URLs from cleaned article HTML.
 */
export function extractArticleImageUrls(cleanHtml: string): string[] {
  if (typeof DOMParser === "undefined") return [];
  const doc = new DOMParser().parseFromString(cleanHtml, "text/html");
  const urls: string[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src")?.trim() ?? "";
    if (
      (src.startsWith("http://") || src.startsWith("https://")) &&
      !seen.has(src)
    ) {
      seen.add(src);
      urls.push(src);
    }
  });
  return urls;
}

function rewriteImageSourcesInHtml(
  html: string,
  imagePathMap: Record<string, string>
): string {
  if (Object.keys(imagePathMap).length === 0 || typeof DOMParser === "undefined") {
    return html;
  }
  const doc = new DOMParser().parseFromString(
    `<div id="__docrun_clip">${html}</div>`,
    "text/html"
  );
  const root = doc.getElementById("__docrun_clip");
  if (!root) return html;
  root.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src")?.trim() ?? "";
    const localRel = imagePathMap[src];
    if (localRel) {
      img.setAttribute("src", localRel);
    }
  });
  return root.innerHTML;
}

/**
 * Convert a cleaned offline Reader article into a standalone Vault Markdown note
 * with YAML frontmatter, body prose, fenced code blocks, localized image paths, and saved highlights.
 */
export function clipArticleToMarkdown(
  article: LoadedArticle,
  imagePathMap?: Record<string, string>
): {
  slug: string;
  suggestedRelPath: string;
  markdown: string;
} {
  const slug = makeArticleSlug(article.meta.title);

  const dateStr = new Date().toISOString().slice(0, 10);
  const htmlWithLocalImgs = imagePathMap
    ? rewriteImageSourcesInHtml(article.html, imagePathMap)
    : article.html;
  const segs = segmentArticleHtml(htmlWithLocalImgs, []);
  const bodyMd = segs
    .map((seg) => {
      if (seg.type === "html") {
        return htmlToMarkdown(seg.html).trim();
      }
      let fence = "```";
      while (seg.code.includes(fence)) {
        fence += "`";
      }
      const lang = seg.language === "text" ? "" : seg.language;
      return `${fence}${lang}\n${seg.code}\n${fence}`;
    })
    .filter(Boolean)
    .join("\n\n");

  const hlSection =
    article.highlights.length > 0
      ? `\n\n## 我的划词批注\n\n${article.highlights
          .map((h) => {
            const noteLine = h.note ? `\n> **想法**：${h.note}` : "";
            return `> ${h.exact_quote}${noteLine}`;
          })
          .join("\n\n")}\n`
      : "";

  const frontmatter = [
    "---",
    `title: "${article.meta.title.replace(/"/g, '\\"')}"`,
    `source: "${article.meta.source_url}"`,
    article.meta.byline ? `author: "${article.meta.byline.replace(/"/g, '\\"')}"` : null,
    `clipped_at: ${dateStr}`,
    "tags: [网页剪藏]",
    "---",
  ]
    .filter(Boolean)
    .join("\n");

  const markdown = `${frontmatter}\n\n# ${article.meta.title}\n\n> 原文来源：[${article.meta.site_name || article.meta.source_url}](${article.meta.source_url})\n\n${bodyMd}${hlSection}\n`;

  return {
    slug,
    suggestedRelPath: `clippings/${slug}.md`,
    markdown,
  };
}

export interface ExtractedArticle {
  title: string;
  byline: string | null;
  siteName: string | null;
  html: string;
}

const FRAME_BLOCKED_HOST_SUFFIXES = [
  "mp.weixin.qq.com",
  "weixin.qq.com",
  "zhihu.com",
  "github.com",
  "medium.com",
  "reddit.com",
  "x.com",
  "twitter.com",
];

/**
 * Major sites known to block third-party iframe embedding via X-Frame-Options,
 * CSP frame-ancestors, or JS frame-busting (even when an intermediate captcha redirect omits the header).
 */
export function isLikelyFrameBlockedHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return FRAME_BLOCKED_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
  } catch {
    return false;
  }
}

export interface VerificationDetection {
  detected: boolean;
  reason: string | null;
  /** Best normal webpage URL to open (e.g. unwrapped `target_url` or original URL instead of captcha redirect). */
  fallbackUrl: string;
}

const VERIFY_URL_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  {
    pattern: /mp\.weixin\.qq\.com\/mp\/(wappoc_appmsgcaptcha|verify|secitptpage)/i,
    reason: "检测到微信环境安全验证，已退回正常页面展示",
  },
  {
    pattern: /(\/cdn-cgi\/challenge-platform|[?&]__cf_chl_)/i,
    reason: "检测到 Cloudflare 安全验证，已退回正常页面展示",
  },
  {
    pattern:
      /(wappoc_appmsgcaptcha|appmsgcaptcha|sec_verify|antispider|robotcheck|botcheck|verify_captcha|geetest|captcha\.html|\/punish\?)/i,
    reason: "检测到站点反爬验证页面，已退回正常页面展示",
  },
  {
    pattern:
      /\/(captcha|verify|challenge|waf|security-check|human-verify)(\/|$|\?)/i,
    reason: "检测到站点安全验证页面，已退回正常页面展示",
  },
];

function unwrapFallbackUrl(requestedUrl: string, finalUrl: string): string {
  try {
    const parsed = new URL(finalUrl);
    for (const key of ["target_url", "redirect_url", "return_url", "next", "url"]) {
      const candidate = parsed.searchParams.get(key)?.trim();
      if (candidate && /^https?:\/\//i.test(candidate)) {
        const isStillVerify = VERIFY_URL_PATTERNS.some((p) =>
          p.pattern.test(candidate)
        );
        if (!isStillVerify) {
          return candidate;
        }
      }
    }
  } catch {
    // ignore malformed URL
  }

  const finalLooksVerify = VERIFY_URL_PATTERNS.some((p) =>
    p.pattern.test(finalUrl)
  );
  if (finalLooksVerify && /^https?:\/\//i.test(requestedUrl)) {
    const reqLooksVerify = VERIFY_URL_PATTERNS.some((p) =>
      p.pattern.test(requestedUrl)
    );
    if (!reqLooksVerify) {
      return requestedUrl;
    }
  }

  return finalUrl || requestedUrl;
}

function extractPlainTextSample(html: string): string {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return withoutScripts;
}

/**
 * Detect whether a fetched webpage is an anti-bot / CAPTCHA / environment verification gate
 * (e.g. WeChat `wappoc_appmsgcaptcha` "环境异常", Cloudflare Turnstile, Zhihu/WAF checks)
 * so the Reader can fall back to normal webpage display instead of saving a broken snippet.
 */
export function detectVerificationChallenge(params: {
  requestedUrl: string;
  finalUrl: string;
  rawHtml: string;
  cleanedText?: string;
  statusCode?: number;
}): VerificationDetection {
  const { requestedUrl, finalUrl, rawHtml, cleanedText, statusCode } = params;
  const fallbackUrl = unwrapFallbackUrl(requestedUrl, finalUrl);

  // 1. High-confidence URL signature (e.g. WeChat wappoc_appmsgcaptcha, Cloudflare challenge)
  for (const rule of VERIFY_URL_PATTERNS) {
    if (rule.pattern.test(finalUrl)) {
      return { detected: true, reason: rule.reason, fallbackUrl };
    }
  }

  // 2. HTTP anti-bot / rate-limit challenge status
  if (statusCode === 403 || statusCode === 429 || statusCode === 503) {
    return {
      detected: true,
      reason: `站点返回访问验证或拦截（HTTP ${statusCode}），已退回正常页面展示`,
      fallbackUrl,
    };
  }

  // 3. Short visible text heuristic (guarded by length <= 900 so real articles discussing CAPTCHA never false-positive)
  const visibleText = (
    cleanedText !== undefined ? cleanedText : extractPlainTextSample(rawHtml)
  ).trim();

  if (visibleText.length <= 900) {
    if (
      /当前环境异常|环境异常[\s\S]{0,60}(完成验证|去验证)/.test(visibleText)
    ) {
      return {
        detected: true,
        reason: "检测到微信环境安全验证，已退回正常页面展示",
        fallbackUrl,
      };
    }

    if (
      /(安全验证|人机验证|滑动验证|行为验证|请完成安全验证|访问验证|操作过于频繁|完成验证后即可继续访问|请完成验证)/.test(
        visibleText
      )
    ) {
      return {
        detected: true,
        reason: "检测到站点安全验证页面，已退回正常页面展示",
        fallbackUrl,
      };
    }

    if (
      /(just a moment|verify you are human|checking your browser|attention required!?\s*\|\s*cloudflare|enable javascript and cookies to continue|ddos protection by)/i.test(
        visibleText
      )
    ) {
      return {
        detected: true,
        reason: "检测到站点人机验证页面，已退回正常页面展示",
        fallbackUrl,
      };
    }

    if (
      visibleText.length <= 500 &&
      /(cf-turnstile|cf-challenge|h-captcha|g-recaptcha|geetest|wappoc_appmsgcaptcha|sec_verify)/i.test(
        rawHtml
      )
    ) {
      return {
        detected: true,
        reason: "检测到站点验证码拦截，已退回正常页面展示",
        fallbackUrl,
      };
    }
  }

  return { detected: false, reason: null, fallbackUrl };
}

export type ArticleSegment =
  | { type: "html"; key: string; html: string }
  | { type: "code"; key: string; language: string; code: string };

const KNOWN_LANG_MAP: Record<string, string> = {
  py: "python",
  python: "python",
  python3: "python",
  js: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  node: "javascript",
  ts: "javascript",
  typescript: "javascript",
  c: "c",
  gcc: "c",
  cpp: "cpp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  rs: "rust",
  rust: "rust",
  go: "go",
  golang: "go",
  sh: "bash",
  bash: "bash",
  shell: "bash",
  zsh: "bash",
};

/**
 * Detect programming language from HTML class attributes (`language-python`, `hljs-rust`, etc.)
 * with lightweight syntax heuristics as fallback for tutorials without explicit classes.
 */
export function detectCodeLanguage(classAttr: string, code: string): string {
  const lower = classAttr.toLowerCase();
  const classMatches = lower.matchAll(/(?:language-|lang-|hljs-)([a-z0-9+#_-]+)/g);
  for (const m of classMatches) {
    const token = m[1];
    if (KNOWN_LANG_MAP[token]) return KNOWN_LANG_MAP[token];
  }
  for (const token of lower.split(/\s+/)) {
    if (KNOWN_LANG_MAP[token]) return KNOWN_LANG_MAP[token];
  }

  // Lightweight heuristics for untagged tutorial snippets
  const trimmed = code.trim();
  if (/#include\s*<(iostream|vector|string|algorithm)>/.test(trimmed) || /\bstd::/.test(trimmed)) {
    return "cpp";
  }
  if (/#include\s*<stdio\.h>/.test(trimmed) || /\bprintf\s*\(/.test(trimmed)) {
    return "c";
  }
  if (/\bfn\s+main\s*\(/.test(trimmed) || /\bprintln!\s*\(/.test(trimmed)) {
    return "rust";
  }
  if (/^\s*package\s+main\b/m.test(trimmed) && /\bfunc\s+main\s*\(/.test(trimmed)) {
    return "go";
  }
  if (/\bconsole\.log\s*\(/.test(trimmed) || /\b(const|let)\s+\w+\s*=/.test(trimmed)) {
    return "javascript";
  }
  if (
    /^\s*(def\s+\w+\s*\(|import\s+\w+|from\s+\w+\s+import|for\s+\w+\s+in\s+)/m.test(trimmed) ||
    /\bprint\s*\(/.test(trimmed)
  ) {
    return "python";
  }
  if (/^#!\/bin\/(ba)?sh/.test(trimmed) || /^\s*echo\s+/m.test(trimmed)) {
    return "bash";
  }

  return "text";
}

function resolveRelativeUrls(doc: Document, baseUrl: string) {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return;
  }

  doc.querySelectorAll("img").forEach((img) => {
    // Support lazy-loaded images common on WeChat / Zhihu / Juejin / Medium
    const rawSrc =
      img.getAttribute("data-src") ||
      img.getAttribute("data-original") ||
      img.getAttribute("data-actualsrc") ||
      img.getAttribute("src");
    if (!rawSrc || rawSrc.startsWith("data:")) return;
    try {
      img.setAttribute("src", new URL(rawSrc, base).toString());
    } catch {
      // ignore invalid URL
    }
  });

  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href");
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
    try {
      a.setAttribute("href", new URL(href, base).toString());
    } catch {
      // ignore invalid URL
    }
  });
}

/**
 * SimpRead-style clean article extraction using Mozilla Readability + strict DOMPurify sanitization.
 */
export function extractCleanArticle(
  rawHtml: string,
  baseUrl: string
): ExtractedArticle {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");
  resolveRelativeUrls(doc, baseUrl);

  // Strip VuePress / VitePress / Docusaurus heading permalink anchors (`<a class="header-anchor">#</a>`)
  doc.querySelectorAll("a.header-anchor, h1 a, h2 a, h3 a, h4 a, h5 a, h6 a").forEach((a) => {
    const txt = a.textContent?.trim() ?? "";
    if (a.classList.contains("header-anchor") || txt === "#" || txt === "¶") {
      a.remove();
    }
  });

  const fallbackTitle =
    doc.querySelector("h1")?.textContent?.trim() ||
    doc.title?.trim() ||
    baseUrl;

  const reader = new Readability(doc);
  const parsed = reader.parse();

  const rawContent = parsed?.content || doc.body?.innerHTML || rawHtml;
  const cleanHtml = DOMPurify.sanitize(rawContent, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ["id", "class", "data-highlight-id"],
    FORBID_ATTR: ["target"],
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form"],
  });

  return {
    title: parsed?.title?.trim() || fallbackTitle,
    byline: parsed?.byline?.trim() || null,
    siteName: parsed?.siteName?.trim() || null,
    html: cleanHtml,
  };
}

/**
 * Split sanitized article HTML into alternating prose HTML chunks and interactive code blocks,
 * and apply saved highlight annotations onto prose text nodes cleanly without breaking markup.
 */
export function segmentArticleHtml(
  cleanHtml: string,
  highlights: HighlightAnnotation[]
): ArticleSegment[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(
    `<div id="__docrun_root">${cleanHtml}</div>`,
    "text/html"
  );
  const root = doc.getElementById("__docrun_root");
  if (!root) return [];

  // Apply text-quote highlights onto non-code text nodes
  if (highlights.length > 0) {
    applyHighlightsToElement(root, highlights);
  }

  // Replace every <pre> containing code with a deterministic placeholder marker
  const extractedCodes: { id: string; language: string; code: string }[] = [];
  const pres = Array.from(root.querySelectorAll("pre"));
  pres.forEach((pre, idx) => {
    const codeEl = pre.querySelector("code");
    const rawCode = (codeEl?.textContent ?? pre.textContent ?? "").replace(/\n$/, "");
    if (!rawCode.trim()) return;

    const classAttr = `${pre.className || ""} ${codeEl?.className || ""}`.trim();
    const language = detectCodeLanguage(classAttr, rawCode);
    const id = `code-${idx}`;
    extractedCodes.push({ id, language, code: rawCode });

    const marker = doc.createComment(`DOCRUN_CODE_SLOT:${idx}`);
    pre.replaceWith(marker);
  });

  const serialized = root.innerHTML;
  const parts = serialized.split(/<!--DOCRUN_CODE_SLOT:(\d+)-->/);
  const segments: ArticleSegment[] = [];

  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      const htmlChunk = parts[i];
      if (htmlChunk && htmlChunk.trim()) {
        segments.push({ type: "html", key: `html-${i}`, html: htmlChunk });
      }
    } else {
      const slotIdx = Number(parts[i]);
      const codeItem = extractedCodes[slotIdx];
      if (codeItem) {
        segments.push({
          type: "code",
          key: codeItem.id,
          language: codeItem.language,
          code: codeItem.code,
        });
      }
    }
  }

  return segments;
}

function applyHighlightsToElement(
  root: HTMLElement,
  highlights: HighlightAnnotation[]
) {
  const doc = root.ownerDocument;
  for (const hl of highlights) {
    const quote = hl.exact_quote.trim();
    if (!quote) continue;

    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      const parent = current.parentElement;
      if (
        parent &&
        !parent.closest("pre, code, mark") &&
        current.textContent &&
        current.textContent.includes(quote)
      ) {
        textNodes.push(current as Text);
      }
      current = walker.nextNode();
    }

    // Highlight first matching text node (preferring prefix/suffix context if multiple matches)
    const targetNode =
      textNodes.find((n) => {
        const txt = n.textContent ?? "";
        return (
          (!hl.prefix || txt.includes(hl.prefix.slice(-8))) &&
          (!hl.suffix || txt.includes(hl.suffix.slice(0, 8)))
        );
      }) ?? textNodes[0];

    if (!targetNode || !targetNode.textContent) continue;
    const text = targetNode.textContent;
    const idx = text.indexOf(quote);
    if (idx < 0) continue;

    const frag = doc.createDocumentFragment();
    if (idx > 0) {
      frag.appendChild(doc.createTextNode(text.slice(0, idx)));
    }
    const mark = doc.createElement("mark");
    mark.setAttribute("data-highlight-id", hl.id);
    mark.className = `docrun-hl docrun-hl-${hl.color || "amber"}`;
    mark.textContent = quote;
    frag.appendChild(mark);
    if (idx + quote.length < text.length) {
      frag.appendChild(doc.createTextNode(text.slice(idx + quote.length)));
    }
    targetNode.parentNode?.replaceChild(frag, targetNode);
  }
}

/**
 * Format a Reader quote into a 100% standard CommonMark/GFM blockquote with a backlink fragment.
 */
export function formatQuoteMarkdown(params: {
  quote: string;
  articleTitle: string;
  sourceUrl: string;
  articleId: string;
  highlightId?: string;
}): string {
  const quotedLines = params.quote
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");

  const baseUrl = params.sourceUrl.split("#")[0];
  const hash = params.highlightId
    ? `#docrun-article=${encodeURIComponent(params.articleId)}&docrun-hl=${encodeURIComponent(params.highlightId)}`
    : `#docrun-article=${encodeURIComponent(params.articleId)}`;

  return `\n${quotedLines}\n>\n> — [${params.articleTitle}](${baseUrl}${hash})\n`;
}

/**
 * Parse a DocRun reader backlink hash from a clicked Markdown link.
 */
export function parseReaderBacklink(
  href: string
): { articleId: string; highlightId?: string } | null {
  const hashIdx = href.indexOf("#");
  if (hashIdx < 0) return null;
  const fragment = href.slice(hashIdx + 1);
  if (!fragment.includes("docrun-article=")) return null;
  const params = new URLSearchParams(fragment);
  const articleId = params.get("docrun-article");
  if (!articleId) return null;
  return {
    articleId,
    highlightId: params.get("docrun-hl") ?? undefined,
  };
}

/**
 * Offline demo tutorial so users can test SimpRead themes, highlights, backlinks,
 * and in-tutorial sandbox code execution immediately without needing a specific URL.
 */
export const DEMO_TUTORIAL_URL = "https://docrun.ink/tutorials/python-and-c-basics";
export const DEMO_TUTORIAL_HTML = `<!doctype html>
<html lang="zh-CN">
<head><title>编程入门：从 Python 循环到 C 语言指针</title></head>
<body>
  <article>
    <h1>编程入门：从 Python 循环到 C 语言指针</h1>
    <p>学习编程最有效的方法不是只看不敲，而是在阅读教程的当下直接改动示例代码、观察运行结果，并把关键理解沉淀成自己的笔记。</p>
    <h2>1. 用 Python 体验列表推导与求和</h2>
    <p>Python 的列表推导式非常简洁，下面这段代码计算 1 到 10 中所有偶数的平方和。你可以直接点击下方代码块右上角的「试运行」，或者把范围改成 20 试试看：</p>
    <pre><code class="language-python">nums = [x * x for x in range(1, 11) if x % 2 == 0]
print("偶数平方:", nums)
print("总和:", sum(nums))</code></pre>
    <h2>2. 理解 C 语言编译与内存安全</h2>
    <p>与解释执行的 Python 不同，C 语言会先由 GCC 编译成机器码再执行。在 DocRun 阅读器里试运行外部教程代码时，系统会强制开启断网只读本地沙箱，放心实验不必担心弄坏电脑：</p>
    <pre><code class="language-c">#include &lt;stdio.h&gt;

int main(void) {
    int arr[] = {10, 20, 30, 40};
    int total = 0;
    for (int i = 0; i &lt; 4; i++) {
        total += arr[i];
    }
    printf("数组之和 = %d\\n", total);
    return 0;
}</code></pre>
    <h2>3. 哪怕只有几行代码片段也能直接运行</h2>
    <p>技术博客里经常只贴核心片段（没有 <code>fn main()</code> 或 <code>#include</code>）。DocRun 会自动识别并补全入口与标准头文件，下面这段 3 行 Rust 片段可以直接点「试运行」：</p>
    <pre><code class="language-rust">let langs = ["Python", "C", "Rust", "Go"];
let joined = langs.join(" + ");
println!("DocRun 片段直跑: {joined}");</code></pre>
    <p>试着选中本段任意文字，体验划词高亮与一键「摘录到笔记」，或者点击代码块上的「克隆到笔记」把你改好的代码直接收进左侧 Markdown 文档！</p>
  </article>
</body>
</html>`;

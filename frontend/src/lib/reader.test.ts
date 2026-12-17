// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  clipArticleToMarkdown,
  DEMO_TUTORIAL_HTML,
  DEMO_TUTORIAL_URL,
  detectCodeLanguage,
  detectVerificationChallenge,
  extractArticleHeadings,
  extractArticleImageUrls,
  extractCleanArticle,
  formatQuoteMarkdown,
  parseReaderBacklink,
  segmentArticleHtml,
} from "./reader";

describe("SimpRead Reader extraction, sanitization & code segmentation", () => {
  it("extracts clean article and strips XSS scripts/handlers", () => {
    const dirtyHtml = `<html><head><title>Test Post</title></head><body>
      <nav>Sidebar Ads</nav>
      <article>
        <h1>Clean Heading</h1>
        <p>First real paragraph of a tutorial with enough text to be recognized by Readability cleanly.</p>
        <p>Second paragraph discussing Rust sandboxes and safe local execution for coding beginners.</p>
        <script>window.pwned = true;</script>
        <img src="/images/pic.png" onerror="alert(1)" />
        <pre><code class="language-python">print("hi")</code></pre>
      </article>
    </body></html>`;

    const extracted = extractCleanArticle(dirtyHtml, "https://example.com/blog/post");
    expect(extracted.title).toContain("Test Post");
    expect(extracted.html).not.toContain("<script");
    expect(extracted.html).not.toContain("onerror");
    expect(extracted.html).toContain("https://example.com/images/pic.png");
  });

  it("segments demo tutorial into prose and runnable code blocks and applies highlights", () => {
    const extracted = extractCleanArticle(DEMO_TUTORIAL_HTML, DEMO_TUTORIAL_URL);
    const segments = segmentArticleHtml(extracted.html, [
      {
        id: "hl-1",
        article_id: "art-1",
        exact_quote: "学习编程最有效的方法不是只看不敲",
        prefix: "",
        suffix: "",
        color: "amber",
        note: null,
        created_at_unix: 0,
      },
    ]);

    const codeSegments = segments.filter((s) => s.type === "code");
    expect(codeSegments).toHaveLength(3);
    expect(codeSegments[0].language).toBe("python");
    expect(codeSegments[1].language).toBe("c");
    expect(codeSegments[2].language).toBe("rust");

    const htmlJoined = segments
      .filter((s) => s.type === "html")
      .map((s) => s.html)
      .join("");
    expect(htmlJoined).toContain('data-highlight-id="hl-1"');
  });

  it("detects languages from classes and syntax heuristics", () => {
    expect(detectCodeLanguage("hljs language-rs", "fn main() {}")).toBe("rust");
    expect(detectCodeLanguage("", 'console.log("hello")')).toBe("javascript");
    expect(detectCodeLanguage("", '#include <stdio.h>\nint main(){printf("a");}')).toBe("c");
  });

  it("formats standard Markdown quote backlinks and parses them back", () => {
    const md = formatQuoteMarkdown({
      quote: "关键结论一行",
      articleTitle: "教程标题",
      sourceUrl: "https://example.com/a",
      articleId: "art-123",
      highlightId: "hl-456",
    });
    expect(md).toContain("> 关键结论一行");
    expect(md).toContain("[教程标题](https://example.com/a#docrun-article=art-123&docrun-hl=hl-456)");

    const parsed = parseReaderBacklink("https://example.com/a#docrun-article=art-123&docrun-hl=hl-456");
    expect(parsed).toEqual({ articleId: "art-123", highlightId: "hl-456" });
  });

  it("extracts article headings for TOC and clips article to standard Markdown", () => {
    const clean = extractCleanArticle(DEMO_TUTORIAL_HTML, DEMO_TUTORIAL_URL);
    const headings = extractArticleHeadings(clean.html);
    expect(headings.length).toBeGreaterThanOrEqual(3);

    const clipped = clipArticleToMarkdown({
      meta: {
        id: "art-1",
        source_url: DEMO_TUTORIAL_URL,
        title: clean.title,
        byline: "DocRun",
        site_name: "docrun.ink",
        saved_at_unix: 1,
        html_rel_path: "art-1.html",
      },
      html: clean.html,
      highlights: [
        {
          id: "hl-1",
          article_id: "art-1",
          exact_quote: "学习编程最有效的方法",
          prefix: "",
          suffix: "",
          color: "amber",
          note: "多动手实践",
          created_at_unix: 1,
        },
      ],
    });
    expect(clipped.suggestedRelPath).toMatch(/^clippings\/.+\.md$/);
    expect(clipped.markdown).toContain("tags: [网页剪藏]");
    expect(clipped.markdown).toContain("```python");
    expect(clipped.markdown).toContain("多动手实践");
  });

  it("extracts remote image URLs and rewrites them to vault-local relative paths when clipping", () => {
    const html = `<article><p>图解：</p><img src="https://cdn.example.com/a.webp" alt="架构图" /><img src="https://cdn.example.com/a.webp" /></article>`;
    const urls = extractArticleImageUrls(html);
    expect(urls).toEqual(["https://cdn.example.com/a.webp"]);

    const clipped = clipArticleToMarkdown(
      {
        meta: {
          id: "art-img",
          source_url: "https://example.com/post",
          title: "MySQL 索引图解",
          byline: null,
          site_name: "Example",
          saved_at_unix: 1,
          html_rel_path: "art-img.html",
        },
        html,
        highlights: [],
      },
      {
        "https://cdn.example.com/a.webp":
          "assets/MySQL-索引图解/img-01-deadbeef.webp",
      }
    );

    expect(clipped.markdown).toContain(
      "![架构图](assets/MySQL-索引图解/img-01-deadbeef.webp)"
    );
    expect(clipped.markdown).not.toContain("https://cdn.example.com/a.webp");
  });

  it("detects WeChat wappoc_appmsgcaptcha verification and unwraps original target URL", () => {
    const res = detectVerificationChallenge({
      requestedUrl: "https://mp.weixin.qq.com/s/abcdef123456",
      finalUrl:
        "https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha?poc_token=HMydlmujg&target_url=https%3A%2F%2Fmp.weixin.qq.com%2Fs%2FrealArticle999",
      rawHtml:
        "<html><body><h1>环境异常</h1><p>当前环境异常，完成验证后即可继续访问。</p><a href='#'>去验证</a></body></html>",
      statusCode: 200,
    });
    expect(res.detected).toBe(true);
    expect(res.reason).toContain("微信");
    expect(res.fallbackUrl).toBe("https://mp.weixin.qq.com/s/realArticle999");
  });

  it("detects Cloudflare / generic short verification pages and HTTP 403/503 gates", () => {
    const cf = detectVerificationChallenge({
      requestedUrl: "https://docs.example.com/guide",
      finalUrl: "https://docs.example.com/guide",
      rawHtml:
        "<html><head><title>Just a moment...</title></head><body>Verify you are human</body></html>",
      statusCode: 403,
    });
    expect(cf.detected).toBe(true);
    expect(cf.fallbackUrl).toBe("https://docs.example.com/guide");

    const textOnly = detectVerificationChallenge({
      requestedUrl: "https://mp.weixin.qq.com/s/xyz",
      finalUrl: "https://mp.weixin.qq.com/s/xyz",
      rawHtml:
        "<html><body><h2>环境异常</h2><p>当前环境异常，完成验证后即可继续访问。</p></body></html>",
      statusCode: 200,
    });
    expect(textOnly.detected).toBe(true);
  });

  it("does NOT false-positive on long normal technical articles mentioning CAPTCHA or 环境异常", () => {
    const longBody = `<article><h1>Web 安全与反爬虫机制详解</h1>${"<p>本文深入分析 Cloudflare、reCAPTCHA 与微信环境异常提示的触发原理以及浏览器指纹机制。</p>".repeat(30)}</article>`;
    const res = detectVerificationChallenge({
      requestedUrl: "https://blog.example.com/anti-bot-notes",
      finalUrl: "https://blog.example.com/anti-bot-notes",
      rawHtml: longBody,
      statusCode: 200,
    });
    expect(res.detected).toBe(false);
    expect(res.reason).toBeNull();
  });
});

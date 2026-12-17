// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  extractOutline,
  htmlToMarkdown,
  markdownToHtml,
  parseWikilinkHref,
} from "./markdown";

describe("Standard CommonMark + GFM Markdown round-trip", () => {
  it("preserves headings, emphasis, fenced code blocks, task lists, and tables", () => {
    const input = `# DocRun 标题

这是一段包含 **加粗**、*斜体* 和 \`inline_code\` 的段落。

## 代码块

\`\`\`python
# This is a Python comment, not a heading
for i in range(3):
    print(i)
\`\`\`

## 任务列表

- [x] 完成本地沙箱
- [ ] 完成阅读器

## 表格

| 语言 | 模式 |
| --- | --- |
| Python | 解释执行 |
| Rust | 编译执行 |
`;

    const html = markdownToHtml(input);
    expect(html).toContain('data-type="taskList"');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('class="language-python"');

    const roundTrip = htmlToMarkdown(html);
    expect(roundTrip).toContain("# DocRun 标题");
    expect(roundTrip).toContain("**加粗**");
    expect(roundTrip).toContain("*斜体*");
    expect(roundTrip).toContain("```python\n# This is a Python comment, not a heading");
    expect(roundTrip).toContain("- [x] 完成本地沙箱");
    expect(roundTrip).toContain("- [ ] 完成阅读器");
    expect(roundTrip).toMatch(/\|\s*语言\s*\|\s*模式\s*\|/);
    expect(roundTrip).toContain("| Rust | 编译执行 |");
  });

  it("preserves KaTeX inline/block math, WikiLinks, and Mermaid blocks losslessly", () => {
    const input = `# 技术写作增强

参见 [[Rust-入门练习]] 与 [[notes/算法|算法笔记]]，以及行内公式 $x_i + y_j = z^2$。

$$
\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}
$$

\`\`\`mermaid
flowchart LR
  A[阅读] --> B[运行]
\`\`\`

代码里的 \`[[not_a_link]]\` 和 \`$not_math$\` 不应被转换。
`;

    const html = markdownToHtml(input);
    expect(html).toContain('data-type="math-inline"');
    expect(html).toContain('data-type="math-block"');
    expect(html).toContain('data-wikilink="Rust-入门练习"');
    expect(html).toContain('data-wikilink-alias="算法笔记"');
    expect(html).toContain('class="language-mermaid"');

    const roundTrip = htmlToMarkdown(html);
    expect(roundTrip).toContain("[[Rust-入门练习]]");
    expect(roundTrip).toContain("[[notes/算法|算法笔记]]");
    expect(roundTrip).toContain("$x_i + y_j = z^2$");
    expect(roundTrip).toContain("$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$");
    expect(roundTrip).toContain("```mermaid\nflowchart LR\n  A[阅读] --> B[运行]\n```");
    expect(roundTrip).toContain("`[[not_a_link]]`");
    expect(roundTrip).toContain("`$not_math$`");
  });

  it("preserves GitHub Callout blockquotes losslessly", () => {
    const input = `> [!TIP]\n> 这是提示内容，支持 **加粗**。\n`;
    const html = markdownToHtml(input);
    expect(html).toContain('data-callout="tip"');
    const roundTrip = htmlToMarkdown(html);
    expect(roundTrip).toContain("> [!TIP]");
    expect(roundTrip).toContain("这是提示内容，支持 **加粗**。");
  });

  it("preserves YAML frontmatter and Unicode relative image paths without mangling", () => {
    const input = `---
title: "C++面试题"
source: "https://www.xiaolincoding.com/interview/cpp.html"
tags: [网页剪藏]
---

# C++面试题

![图解](assets/C++面试题/img-01-8efaeb54.webp)
`;
    const html = markdownToHtml(input);
    expect(html).toContain('data-type="frontmatter"');
    expect(html).not.toContain("<h2>title:");

    const roundTrip = htmlToMarkdown(html);
    expect(roundTrip).toContain("---\ntitle: \"C++面试题\"");
    expect(roundTrip).toContain("![图解](assets/C++面试题/img-01-8efaeb54.webp)");
  });

  it("parses wikilink hrefs accurately", () => {
    expect(
      parseWikilinkHref("wikilink://Rust-%E5%85%A5%E9%97%A8%E7%BB%83%E4%B9%A0")
    ).toEqual({
      target: "Rust-入门练习",
      alias: undefined,
    });
    expect(
      parseWikilinkHref("wikilink://notes%2Falgo?alias=%E7%AE%97%E6%B3%95")
    ).toEqual({
      target: "notes/algo",
      alias: "算法",
    });
    expect(parseWikilinkHref("https://docrun.ink")).toBeNull();
  });

  it("extracts outline headings while ignoring comments inside fenced code blocks and cleaning anchor links", () => {
    const md = `# Title
\`\`\`python
# Not a heading
## Also not a heading
\`\`\`
## [#](#c-%E5%9F%BA%E7%A1%80) C++基础
### [#](#%E4%BB%80%E4%B9%88%E6%98%AF%E6%8C%87%E9%92%88) **什么是指针**与 \`nullptr\`
### 参见 [[notes/algo|算法笔记]] 与 [官方文档](https://docrun.ink)
`;
    const outline = extractOutline(md);
    expect(outline).toEqual([
      { level: 1, text: "Title", index: 0 },
      { level: 2, text: "C++基础", index: 1 },
      { level: 3, text: "什么是指针与 nullptr", index: 2 },
      { level: 3, text: "参见 算法笔记 与 官方文档", index: 3 },
    ]);
  });
});

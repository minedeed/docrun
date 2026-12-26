import { describe, expect, it } from "vitest";
import type { JSONContent } from "@tiptap/react";
import { markdownToRawHtml } from "./markdownCore";
import { tiptapJsonToMarkdown } from "./tiptapJsonToMarkdown";

describe("tiptapJsonToMarkdown (Web Worker DOM-free serializer)", () => {
  it("serializes frontmatter, headings, inline marks, wikilinks, math, and images losslessly", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "frontmatter",
          attrs: {
            yaml: 'title: "C++面试题"\ntags: [网页剪藏]',
          },
        },
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "C++面试题" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "包含 " },
            { type: "text", text: "加粗", marks: [{ type: "bold" }] },
            { type: "text", text: "、" },
            { type: "text", text: "斜体", marks: [{ type: "italic" }] },
            { type: "text", text: "、" },
            { type: "text", text: "std::vector", marks: [{ type: "code" }] },
            { type: "text", text: " 与 " },
            {
              type: "text",
              text: "算法笔记",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "wikilink://notes%2F%E7%AE%97%E6%B3%95?alias=%E7%AE%97%E6%B3%95%E7%AC%94%E8%AE%B0",
                  },
                },
              ],
            },
            { type: "text", text: " 以及 " },
            { type: "mathInline", attrs: { latex: "O(n \\log n)" } },
            { type: "text", text: "。" },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "image",
              attrs: {
                src: "assets/C++%E9%9D%A2%E8%AF%95%E9%A2%98/img-01.webp",
                alt: "内存布局",
              },
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "vaultAttachment",
              attrs: {
                href: "assets/%E6%96%B9%E6%A1%88%E8%AF%B4%E6%98%8E-a1b2c3d4.pdf",
                name: "方案说明.pdf",
              },
            },
          ],
        },
        {
          type: "mathBlock",
          attrs: { latex: "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}" },
        },
      ],
    };

    const md = tiptapJsonToMarkdown(doc);
    expect(md).toContain('---\ntitle: "C++面试题"\ntags: [网页剪藏]\n---');
    expect(md).toContain("# C++面试题");
    expect(md).toContain("**加粗**");
    expect(md).toContain("*斜体*");
    expect(md).toContain("`std::vector`");
    expect(md).toContain("[[notes/算法|算法笔记]]");
    expect(md).toContain("$O(n \\log n)$");
    expect(md).toContain("![内存布局](assets/C++面试题/img-01.webp)");
    expect(md).toContain("[📎 方案说明.pdf](assets/方案说明-a1b2c3d4.pdf)");
    expect(md).toContain("$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$");
  });

  it("serializes callouts, fenced code blocks with nested backticks, task lists, and GFM tables", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          attrs: { callout: "tip" },
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "使用原子写入避免损坏" }],
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "markdown" },
          content: [{ type: "text", text: "```cpp\nint x = 1;\n```" }],
        },
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [
                { type: "paragraph", content: [{ type: "text", text: "Web Worker 序列化" }] },
              ],
            },
            {
              type: "taskItem",
              attrs: { checked: false },
              content: [
                { type: "paragraph", content: [{ type: "text", text: "后台线程写盘" }] },
              ],
            },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "线程" }] }],
                },
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "职责" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Web Worker" }] }],
                },
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "JSON -> MD" }] }],
                },
              ],
            },
          ],
        },
      ],
    };

    const md = tiptapJsonToMarkdown(doc);
    expect(md).toContain("> [!TIP]\n> 使用原子写入避免损坏");
    expect(md).toContain("````markdown\n```cpp\nint x = 1;\n```\n````");
    expect(md).toContain("- [x] Web Worker 序列化");
    expect(md).toContain("- [ ] 后台线程写盘");
    expect(md).toContain("| 线程 | 职责 |\n| --- | --- |\n| Web Worker | JSON -> MD |");
  });

  it("parses and serializes extended Markdown: ==highlight==, <details>, [TOC], and [^footnote]", () => {
    const src = `[TOC]\n\n这是一段 ==重点高亮== 文本[^note1]。\n\n<details>\n<summary>折叠标题</summary>\n\n隐藏正文内容\n\n</details>\n`;
    const html = markdownToRawHtml(src);
    expect(html).toContain('data-type="toc-block"');
    expect(html).toContain('<mark class="docrun-md-highlight">重点高亮</mark>');
    expect(html).toContain('data-type="footnote-ref" data-id="note1"');
    expect(html).toContain('data-type="details-block"');
    expect(html).toContain('data-summary="折叠标题"');

    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "tocBlock" },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "包含 " },
            { type: "text", text: "高亮词", marks: [{ type: "highlight" }] },
            { type: "footnoteRef", attrs: { id: "1" } },
          ],
        },
        {
          type: "detailsBlock",
          attrs: { summary: "展开细节", body: "内部说明" },
        },
      ],
    };
    const md = tiptapJsonToMarkdown(doc);
    expect(md).toContain("[TOC]");
    expect(md).toContain("==高亮词==[^1]");
    expect(md).toContain("<details>\n<summary>展开细节</summary>\n\n内部说明\n\n</details>");
  });
});

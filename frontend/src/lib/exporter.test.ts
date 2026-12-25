// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { codeOutputKey } from "../store/docrunStore";
import {
  buildMarkdownWithOutputs,
  buildStandaloneHtml,
  inlineMarkdownImagesAsBase64,
} from "./exporter";

describe("Note exporter (Markdown with output & standalone HTML)", () => {
  it("appends latest sandbox run output after matching fenced code block", () => {
    const md = `# Demo

\`\`\`python
print("hi")
\`\`\`
`;
    const outputs = {
      [codeOutputKey("python", 'print("hi")')]: {
        stdout: "hi\n",
        stderr: "",
        exitCode: 0,
        elapsedMs: 42,
        language: "python",
        updatedAt: Date.now(),
      },
    };
    const exported = buildMarkdownWithOutputs(md, outputs, true);
    expect(exported).toContain("**运行输出**");
    expect(exported).toContain("exit 0 · 42ms");
    expect(exported).toContain("> hi");
  });

  it("renders standalone HTML with KaTeX math and clean styling", () => {
    const html = buildStandaloneHtml({
      title: "测试笔记",
      markdown: "# 标题\n\n公式 $E=mc^2$ 与代码。\n",
    });
    expect(html).toContain("<title>测试笔记 — DocRun</title>");
    expect(html).toContain("<h1>标题</h1>");
    expect(html).toContain("<math");
  });

  it("inlines local Vault Markdown and HTML images as Base64 while preserving code blocks and remote URLs", async () => {
    const md = [
      "# 带图文档",
      "",
      '![架构图](../assets/arch.png "系统图")',
      '<img src="assets/logo.webp" alt="logo" />',
      "![外链](https://example.com/a.png)",
      "![已有Base64](data:image/png;base64,AAAA)",
      "",
      "```markdown",
      "![示例代码](assets/arch.png)",
      "```",
    ].join("\n");

    const assets: Record<string, string> = {
      "assets/arch.png": "data:image/png;base64,ARCHDATA",
      "assets/logo.webp": "data:image/webp;base64,LOGODATA",
    };

    const out = await inlineMarkdownImagesAsBase64(
      md,
      "notes/spec.md",
      async (rel) => assets[rel] ?? null
    );

    expect(out).toContain('![架构图](data:image/png;base64,ARCHDATA "系统图")');
    expect(out).toContain('<img src="data:image/webp;base64,LOGODATA" alt="logo" />');
    expect(out).toContain("![外链](https://example.com/a.png)");
    expect(out).toContain("![已有Base64](data:image/png;base64,AAAA)");
    expect(out).toContain("![示例代码](assets/arch.png)");
  });
});

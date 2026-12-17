// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { codeOutputKey } from "../store/docrunStore";
import { buildMarkdownWithOutputs, buildStandaloneHtml } from "./exporter";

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
});

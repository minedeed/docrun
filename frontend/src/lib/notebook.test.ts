import { describe, expect, it } from "vitest";
import { extractFixedCodeBlock } from "./aiConfig";
import {
  maybeInjectPythonRichHook,
  NOTEBOOK_CTX_SENTINEL,
  parseRichOutputs,
  parseSqlOutput,
  RICH_OUTPUT_PREFIX,
  SQL_TABLE_PREFIX,
  stitchNotebookContext,
  stripContextOutput,
} from "./notebook";

describe("Notebook cross-block context & SQL table parsing", () => {
  it("stitches preceding Python blocks with sentinel and strips setup stdout", () => {
    const res = stitchNotebookContext(
      "python",
      ["x = 40\nprint('setup noise')"],
      "print(x + 2)"
    );
    expect(res.usedCount).toBe(1);
    expect(res.sentinel).toBe(NOTEBOOK_CTX_SENTINEL);
    expect(res.code).toContain("x = 40");
    expect(res.code).toContain("print(x + 2)");

    const cleaned = stripContextOutput(
      `setup noise\n${NOTEBOOK_CTX_SENTINEL}\n42\n`,
      res.sentinel
    );
    expect(cleaned).toBe("42\n");
  });

  it("keeps only DDL/DML setup statements when stitching SQL blocks", () => {
    const res = stitchNotebookContext(
      "sql",
      ["CREATE TABLE t(a INT); INSERT INTO t VALUES (1); SELECT * FROM t;"],
      "SELECT COUNT(*) FROM t;"
    );
    expect(res.usedCount).toBe(1);
    expect(res.code).toContain("CREATE TABLE t(a INT);");
    expect(res.code).toContain("INSERT INTO t VALUES (1);");
    expect(res.code).not.toContain("SELECT * FROM t;");
    expect(res.code).toContain("SELECT COUNT(*) FROM t;");
  });

  it("parses structured SQL table payloads cleanly from stdout", () => {
    const payload = JSON.stringify({
      columns: ["name", "score"],
      rows: [["Alice", "98"]],
      truncated: false,
      total_rows: 1,
    });
    const parsed = parseSqlOutput(`${SQL_TABLE_PREFIX}${payload}\n`);
    expect(parsed.tables).toHaveLength(1);
    expect(parsed.tables[0].columns).toEqual(["name", "score"]);
    expect(parsed.tables[0].rows).toEqual([["Alice", "98"]]);
    expect(parsed.plainText).toBe("");
  });

  it("parses rich image/json/table payloads and standalone SVG from stdout", () => {
    const imgLine = `${RICH_OUTPUT_PREFIX}${JSON.stringify({
      kind: "image",
      mime: "image/png",
      data: "iVBORw0KGgo=",
      caption: "Sine Wave",
    })}`;
    const jsonLine = `${RICH_OUTPUT_PREFIX}${JSON.stringify({
      kind: "json",
      title: "Metrics",
      data: { ok: true, count: 3 },
    })}`;
    const stdout = [
      "hello",
      imgLine,
      jsonLine,
      '<svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>',
      "done",
    ].join("\n");

    const parsed = parseRichOutputs(stdout);
    expect(parsed.items).toHaveLength(3);
    expect(parsed.items[0]).toMatchObject({ kind: "image", mime: "image/png", caption: "Sine Wave" });
    expect(parsed.items[1]).toMatchObject({ kind: "json", title: "Metrics" });
    expect(parsed.items[2]).toMatchObject({ kind: "svg" });
    expect(parsed.plainText).toBe("hello\n\ndone");
  });

  it("injects matplotlib headless hook only for python snippets importing matplotlib", () => {
    const plain = maybeInjectPythonRichHook("python", "print(1 + 1)");
    expect(plain.injected).toBe(false);

    const mpl = maybeInjectPythonRichHook(
      "python",
      "import matplotlib.pyplot as plt\nplt.plot([1,2,3])\nplt.show()"
    );
    expect(mpl.injected).toBe(true);
    expect(mpl.code).toContain("_dr_mpl.use('Agg')");
    expect(mpl.code).toContain("__DOCRUN_RICH__:");

    const rust = maybeInjectPythonRichHook("rust", "// matplotlib comment");
    expect(rust.injected).toBe(false);
  });

  it("extracts fenced fixed code blocks from AI diagnostic replies", () => {
    const reply = "报错原因是除以 0。\n\n```python\nx = 10 / 2\nprint(x)\n```\n";
    expect(extractFixedCodeBlock(reply)).toBe("x = 10 / 2\nprint(x)");
    expect(extractFixedCodeBlock("no code fence here")).toBeNull();
  });
});

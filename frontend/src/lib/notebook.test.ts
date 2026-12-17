import { describe, expect, it } from "vitest";
import {
  NOTEBOOK_CTX_SENTINEL,
  parseSqlOutput,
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
});

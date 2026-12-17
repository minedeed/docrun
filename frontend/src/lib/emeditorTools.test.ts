import { describe, expect, it } from "vitest";
import {
  addLineNumbers,
  convertCase,
  decodeBase64Utf8,
  deduplicateLines,
  encodeBase64Utf8,
  extractMatches,
  filterLines,
  runBatchReplace,
  sortLines,
  toHalfWidth,
  unescapeUnicode,
  escapeUnicode,
} from "./textTools";
import {
  computeColumnStats,
  csvToMarkdownTable,
  dedupCsvRows,
  filterCsvRows,
  mergeCsvColumns,
  parseCsv,
  serializeCsv,
  sortCsvByColumn,
  splitCsvColumn,
} from "./csvEngine";
import { applyHunkFromRight, computeSideBySideDiff } from "./diffEngine";
import { generateMacroFromSteps, runJsMacro } from "./macros";
import { generateQrMatrix } from "./qrcode";

describe("EmEditor TextTools engine", () => {
  it("sorts lines by numeric, IPv4, and length", () => {
    expect(sortLines("10 apples\n2 pears\n100 figs", "numeric-asc")).toBe(
      "2 pears\n10 apples\n100 figs"
    );
    expect(sortLines("10.0.0.2\n10.0.0.10\n10.0.0.1", "ip-asc")).toBe(
      "10.0.0.1\n10.0.0.2\n10.0.0.10"
    );
    expect(sortLines("aaa\na\naa", "length-asc")).toBe("a\naa\naaa");
  });

  it("deduplicates, numbers, filters, and extracts regex matches", () => {
    const dedup = deduplicateLines("A\nb\na\nc", { caseSensitive: false });
    expect(dedup.output).toBe("A\nb\nc");
    expect(dedup.removedCount).toBe(1);

    expect(addLineNumbers("x\ny", { start: 1, padWidth: 2, separator: ") " })).toBe(
      "01) x\n02) y"
    );

    const filtered = filterLines("ERROR: fail\nINFO: ok\nERROR: boom", "ERROR", {
      invert: true,
    });
    expect(filtered.output).toBe("INFO: ok");

    const urls = extractMatches("visit https://a.io and https://a.io/x", "https?://[^\\s]+", {
      isRegex: true,
      uniqueOnly: true,
    });
    expect(urls).toEqual(["https://a.io", "https://a.io/x"]);
  });

  it("runs ordered batch regex replace rules and encoding conversions", () => {
    const report = runBatchReplace("hello  192.168.1.5  world", [
      {
        id: "r1",
        find: "\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b",
        replace: "[IP]",
        isRegex: true,
        caseSensitive: true,
        enabled: true,
      },
      {
        id: "r2",
        find: " {2,}",
        replace: " ",
        isRegex: true,
        caseSensitive: true,
        enabled: true,
      },
    ]);
    expect(report.output).toBe("hello [IP] world");
    expect(report.totalReplacements).toBe(3);

    expect(decodeBase64Utf8(encodeBase64Utf8("你好 DocRun!"))).toBe("你好 DocRun!");
    expect(unescapeUnicode(escapeUnicode("中文"))).toBe("中文");
    expect(toHalfWidth("ＡＢＣ１２３")).toBe("ABC123");
    expect(convertCase("hello_world", "camel")).toBe("helloWorld");
    expect(convertCase("helloWorld", "snake")).toBe("hello_world");
  });
});

describe("EmEditor CSV Cell Mode engine", () => {
  it("preserves leading zeros, parses quoted fields, sorts, filters, splits, merges, and computes stats", () => {
    const raw = `id,name,score\n001,"Alice, A",95\n002,Bob,80\n001,"Alice, A",95\n003,Carol,100`;
    const table = parseCsv(raw, ",");
    expect(table.rows[0][0]).toBe("001"); // Leading zero preserved!
    expect(table.rows[0][1]).toBe("Alice, A");

    const deduped = dedupCsvRows(table, 0);
    expect(deduped.removed).toBe(1);
    expect(deduped.table.rows.length).toBe(3);

    const sorted = sortCsvByColumn(deduped.table, 2, { numeric: true, descending: true });
    expect(sorted.rows[0][1]).toBe("Carol");

    const gt90 = filterCsvRows(sorted.rows, { query: ">=95", columnIndex: 2 });
    expect(gt90.length).toBe(2);

    const stats = computeColumnStats(deduped.table.rows, 2);
    expect(stats.sum).toBe(275);
    expect(stats.min).toBe(80);
    expect(stats.max).toBe(100);

    const split = splitCsvColumn(
      parseCsv("tag\nfoo-bar\nbaz-qux", ","),
      0,
      "-"
    );
    expect(split.headers).toEqual(["tag_1", "tag_2"]);
    expect(split.rows[0]).toEqual(["foo", "bar"]);

    const merged = mergeCsvColumns(split, 0, 1, ":");
    expect(merged.rows[0]).toEqual(["foo:bar"]);

    const md = csvToMarkdownTable(merged);
    expect(md).toContain("| foo:bar |");
    expect(serializeCsv(parseCsv(md))).toContain("foo:bar");
  });
});

describe("EmEditor Diff & Macro engines", () => {
  it("computes side-by-side diff hunks and applies hunk merge cleanly", () => {
    const left = "line1\nold2\nline3";
    const right = "line1\nnew2\nline3\nline4";
    const diff = computeSideBySideDiff(left, right);
    expect(diff.changedCount).toBe(1);
    expect(diff.addedCount).toBe(1);
    expect(diff.hunks.length).toBe(2);

    const mergedFirst = applyHunkFromRight(left, diff.hunks[0]);
    expect(mergedFirst).toBe("line1\nnew2\nline3");
  });

  it("executes JS macros with doc API and generates macro scripts from recorded steps", () => {
    const res = runJsMacro(
      `doc.trimLines(); doc.dedup(); doc.sortLines(); doc.log("done", doc.lines.length);`,
      "  b \na\n b\n"
    );
    expect(res.ok).toBe(true);
    expect(res.outputText).toBe("\na\nb");
    expect(res.logs[0]).toBe("done 3");

    const script = generateMacroFromSteps([{ label: "去重", jsLine: "doc.dedup();" }]);
    expect(script).toContain("doc.dedup();");
  });

  it("generates a valid offline QR matrix for LAN companion pairing URLs", () => {
    const url = "http://192.168.1.100:17395/?token=0123456789abcdef0123456789abcdef";
    const matrix = generateQrMatrix(url);
    expect(matrix.length).toBeGreaterThanOrEqual(29);
    expect(matrix.every((row) => row.length === matrix.length)).toBe(true);
    // Top-left 7x7 finder pattern outer ring must be dark
    for (let i = 0; i < 7; i++) {
      expect(matrix[0][i]).toBe(true);
      expect(matrix[6][i]).toBe(true);
      expect(matrix[i][0]).toBe(true);
      expect(matrix[i][6]).toBe(true);
    }
    // Center 3x3 of finder pattern must be dark
    expect(matrix[3][3]).toBe(true);
    // Separator around top-left finder must be light
    expect(matrix[0][7]).toBe(false);
    expect(matrix[7][0]).toBe(false);
  });
});

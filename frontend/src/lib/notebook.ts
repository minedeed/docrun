export interface SqlTablePayload {
  columns: string[];
  rows: string[][];
  truncated: boolean;
  total_rows: number;
}

export const SQL_TABLE_PREFIX = "__DOCRUN_SQL_TABLE__:";
export const RICH_OUTPUT_PREFIX = "__DOCRUN_RICH__:";
export const NOTEBOOK_CTX_SENTINEL = "__DOCRUN_NB_CTX_START__";

export type RichOutputItem =
  | { kind: "image"; mime: string; data: string; caption?: string }
  | { kind: "svg"; svg: string; caption?: string }
  | { kind: "json"; data: unknown; title?: string }
  | { kind: "table"; columns: string[]; rows: string[][]; title?: string };

export function normalizeNotebookLang(lang: string): string {
  const k = lang.trim().toLowerCase();
  if (["py", "python", "python3"].includes(k)) return "python";
  if (["js", "javascript", "mjs", "node"].includes(k)) return "javascript";
  if (["ts", "typescript"].includes(k)) return "typescript";
  if (["rb", "ruby"].includes(k)) return "ruby";
  if (["sql", "sqlite", "sqlite3"].includes(k)) return "sql";
  if (["sh", "bash", "shell", "zsh"].includes(k)) return "bash";
  return k;
}

export function supportsNotebookContext(lang: string): boolean {
  const n = normalizeNotebookLang(lang);
  return ["python", "javascript", "typescript", "ruby", "sql", "bash"].includes(n);
}

/**
 * Stitch preceding same-language blocks ahead of `currentCode` so Notebook-style
 * variable/function/table definitions carry across code blocks while hiding prior stdout.
 */
export function stitchNotebookContext(
  language: string,
  precedingBlocks: string[],
  currentCode: string
): { code: string; sentinel: string | null; usedCount: number } {
  const cleanPrev = precedingBlocks.map((b) => b.trim()).filter(Boolean);
  if (cleanPrev.length === 0) {
    return { code: currentCode, sentinel: null, usedCount: 0 };
  }

  const norm = normalizeNotebookLang(language);
  if (norm === "python") {
    const joined = [
      ...cleanPrev,
      `print("${NOTEBOOK_CTX_SENTINEL}", flush=True)`,
      currentCode,
    ].join("\n\n");
    return {
      code: joined,
      sentinel: NOTEBOOK_CTX_SENTINEL,
      usedCount: cleanPrev.length,
    };
  }
  if (norm === "javascript" || norm === "typescript") {
    const joined = [
      ...cleanPrev,
      `console.log("${NOTEBOOK_CTX_SENTINEL}");`,
      currentCode,
    ].join("\n\n");
    return {
      code: joined,
      sentinel: NOTEBOOK_CTX_SENTINEL,
      usedCount: cleanPrev.length,
    };
  }
  if (norm === "ruby") {
    const joined = [
      ...cleanPrev,
      `puts "${NOTEBOOK_CTX_SENTINEL}"`,
      currentCode,
    ].join("\n\n");
    return {
      code: joined,
      sentinel: NOTEBOOK_CTX_SENTINEL,
      usedCount: cleanPrev.length,
    };
  }
  if (norm === "bash") {
    const joined = [
      ...cleanPrev,
      `echo "${NOTEBOOK_CTX_SENTINEL}"`,
      currentCode,
    ].join("\n\n");
    return {
      code: joined,
      sentinel: NOTEBOOK_CTX_SENTINEL,
      usedCount: cleanPrev.length,
    };
  }
  if (norm === "sql") {
    // Keep DDL / DML setup statements from previous blocks and drop standalone SELECTs
    const setupStmts: string[] = [];
    for (const block of cleanPrev) {
      for (const stmt of block.split(";")) {
        const t = stmt.trim();
        if (!t) continue;
        if (!/^(?:SELECT|PRAGMA|EXPLAIN)\b/i.test(t)) {
          setupStmts.push(`${t};`);
        }
      }
    }
    if (setupStmts.length === 0) {
      return { code: currentCode, sentinel: null, usedCount: 0 };
    }
    return {
      code: `${setupStmts.join("\n")}\n\n${currentCode}`,
      sentinel: null,
      usedCount: cleanPrev.length,
    };
  }

  return { code: currentCode, sentinel: null, usedCount: 0 };
}

/**
 * Strip output produced by preceding context setup blocks up through `sentinel`.
 */
export function stripContextOutput(rawStdout: string, sentinel: string | null): string {
  if (!sentinel) return rawStdout;
  const idx = rawStdout.lastIndexOf(sentinel);
  if (idx < 0) return rawStdout;
  const after = rawStdout.slice(idx + sentinel.length);
  return after.replace(/^\r?\n/, "");
}

/**
 * Separate structured SQL JSON table payloads from plain stdout lines.
 */
export function parseSqlOutput(stdout: string): {
  tables: SqlTablePayload[];
  plainText: string;
} {
  const tables: SqlTablePayload[] = [];
  const plainLines: string[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith(SQL_TABLE_PREFIX)) {
      const rawJson = line.slice(SQL_TABLE_PREFIX.length);
      try {
        tables.push(JSON.parse(rawJson) as SqlTablePayload);
        continue;
      } catch {
        // fall back to plain line
      }
    }
    plainLines.push(line);
  }

  const plainText = plainLines.join("\n").trim();
  return { tables, plainText };
}

const ALLOWED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
]);

/**
 * Parse rich media output lines (`__DOCRUN_RICH__:{...}`) and standalone `<svg>...</svg>`
 * blocks from sandbox stdout while preserving ordinary plain text lines.
 */
export function parseRichOutputs(stdout: string): {
  items: RichOutputItem[];
  plainText: string;
} {
  const items: RichOutputItem[] = [];
  const remainingLines: string[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith(RICH_OUTPUT_PREFIX)) {
      const rawJson = line.slice(RICH_OUTPUT_PREFIX.length).trim();
      try {
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;
        if (parsed.kind === "image" && typeof parsed.data === "string") {
          const mime =
            typeof parsed.mime === "string" &&
            ALLOWED_IMAGE_MIMES.has(parsed.mime.toLowerCase())
              ? parsed.mime.toLowerCase()
              : "image/png";
          items.push({
            kind: "image",
            mime,
            data: parsed.data,
            caption:
              typeof parsed.caption === "string" ? parsed.caption : undefined,
          });
          continue;
        }
        if (parsed.kind === "svg" && typeof parsed.svg === "string") {
          items.push({
            kind: "svg",
            svg: parsed.svg,
            caption:
              typeof parsed.caption === "string" ? parsed.caption : undefined,
          });
          continue;
        }
        if (parsed.kind === "json" && "data" in parsed) {
          items.push({
            kind: "json",
            data: parsed.data,
            title: typeof parsed.title === "string" ? parsed.title : undefined,
          });
          continue;
        }
        if (
          parsed.kind === "table" &&
          Array.isArray(parsed.columns) &&
          Array.isArray(parsed.rows)
        ) {
          items.push({
            kind: "table",
            columns: parsed.columns.map(String),
            rows: parsed.rows.map((r) =>
              Array.isArray(r) ? r.map(String) : [String(r)]
            ),
            title: typeof parsed.title === "string" ? parsed.title : undefined,
          });
          continue;
        }
      } catch {
        // Fall through to plain output
      }
    }
    remainingLines.push(line);
  }

  let plainText = remainingLines.join("\n");

  // Auto-detect clean standalone `<svg ...>...</svg>` snippets printed directly to stdout
  const svgRegex = /<svg\b[^>]*>[\s\S]*?<\/svg>/gi;
  plainText = plainText.replace(svgRegex, (svgMatch) => {
    items.push({ kind: "svg", svg: svgMatch });
    return "";
  });

  return { items, plainText: plainText.trim() };
}

/**
 * When a Python snippet uses matplotlib/pyplot in our headless sandbox, transparently hook
 * `plt.show()` to serialize open figures as `__DOCRUN_RICH__` PNG frames so charts render inline.
 */
export function maybeInjectPythonRichHook(
  language: string,
  code: string
): { code: string; injected: boolean } {
  if (normalizeNotebookLang(language) !== "python") {
    return { code, injected: false };
  }
  if (!/\b(?:matplotlib|pyplot)\b/.test(code)) {
    return { code, injected: false };
  }
  const hook = [
    "try:",
    "    import io as _dr_io, base64 as _dr_b64, json as _dr_json, matplotlib as _dr_mpl",
    "    _dr_mpl.use('Agg')",
    "    import matplotlib.pyplot as _dr_plt",
    "    def _dr_show(*_a, **_kw):",
    "        for _num in _dr_plt.get_fignums():",
    "            _fig = _dr_plt.figure(_num)",
    "            _buf = _dr_io.BytesIO()",
    "            _fig.savefig(_buf, format='png', bbox_inches='tight', dpi=130)",
    "            print('__DOCRUN_RICH__:' + _dr_json.dumps({'kind':'image','mime':'image/png','data':_dr_b64.b64encode(_buf.getvalue()).decode('ascii')}), flush=True)",
    "        _dr_plt.close('all')",
    "    _dr_plt.show = _dr_show",
    "except Exception:",
    "    pass",
  ].join("\n");
  return { code: `${hook}\n${code}`, injected: true };
}

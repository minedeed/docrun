export interface SqlTablePayload {
  columns: string[];
  rows: string[][];
  truncated: boolean;
  total_rows: number;
}

export const SQL_TABLE_PREFIX = "__DOCRUN_SQL_TABLE__:";
export const NOTEBOOK_CTX_SENTINEL = "__DOCRUN_NB_CTX_START__";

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

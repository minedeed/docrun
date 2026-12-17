/**
 * EmEditor-inspired CSV / TSV / DSV Cell Mode Engine.
 * Preserves all strings verbatim (no Excel auto-mangling of leading zeros or 64-bit IDs).
 */

export type CsvDelimiter = "," | "\t" | ";" | "|";

export interface CsvTable {
  delimiter: CsvDelimiter;
  headers: string[];
  rows: string[][];
}

export interface ColumnStats {
  total: number;
  nonEmpty: number;
  unique: number;
  numericCount: number;
  sum: number | null;
  avg: number | null;
  min: number | null;
  max: number | null;
}

export function detectCsvDelimiter(raw: string): CsvDelimiter {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 10);

  if (lines.length === 0) return ",";

  // Markdown pipe table detection
  if (
    lines.length >= 2 &&
    lines[0].startsWith("|") &&
    /^\|?[\s:-]+\|/.test(lines[1])
  ) {
    return "|";
  }

  const candidates: CsvDelimiter[] = [",", "\t", ";", "|"];
  let best: CsvDelimiter = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = lines.map((l) => countUnquotedChar(l, delim));
    const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
    if (avg < 0.5) continue;
    const consistent = counts.every((c) => c === counts[0]);
    const score = avg * (consistent ? 2.5 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

function countUnquotedChar(line: string, target: string): number {
  let inQuotes = false;
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === target) {
      count++;
    }
  }
  return count;
}

/**
 * Parse RFC-4180 CSV/TSV/DSV or GFM Markdown table into a normalized rectangular `CsvTable`.
 */
export function parseCsv(
  raw: string,
  delimiter?: CsvDelimiter,
  hasHeader = true
): CsvTable {
  const trimmed = raw.trim();
  const delim = delimiter ?? detectCsvDelimiter(trimmed);
  if (!trimmed) {
    return { delimiter: delim, headers: ["Col 1", "Col 2"], rows: [["", ""]] };
  }

  // Handle GFM Markdown table cleanly if detected
  const rawLines = trimmed.replace(/\r\n/g, "\n").split("\n");
  if (
    delim === "|" &&
    rawLines.length >= 2 &&
    rawLines[0].trim().startsWith("|") &&
    /^\|?[\s:-]+\|/.test(rawLines[1].trim())
  ) {
    const parseMdRow = (line: string): string[] => {
      let s = line.trim();
      if (s.startsWith("|")) s = s.slice(1);
      if (s.endsWith("|")) s = s.slice(0, -1);
      return s.split("|").map((cell) => cell.trim());
    };
    const headers = parseMdRow(rawLines[0]);
    const rows = rawLines
      .slice(2)
      .filter((l) => l.trim().length > 0)
      .map(parseMdRow);
    return normalizeTable({ delimiter: ",", headers, rows });
  }

  const parsedRows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      parsedRows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    parsedRows.push(row);
  }

  // Drop trailing blank line produced by final newline
  while (
    parsedRows.length > 1 &&
    parsedRows[parsedRows.length - 1].length === 1 &&
    parsedRows[parsedRows.length - 1][0] === ""
  ) {
    parsedRows.pop();
  }

  if (parsedRows.length === 0) {
    return { delimiter: delim, headers: ["Col 1"], rows: [] };
  }

  if (hasHeader) {
    return normalizeTable({
      delimiter: delim,
      headers: parsedRows[0],
      rows: parsedRows.slice(1),
    });
  }
  const colCount = Math.max(...parsedRows.map((r) => r.length), 1);
  const headers = Array.from({ length: colCount }, (_, idx) => `Col ${idx + 1}`);
  return normalizeTable({ delimiter: delim, headers, rows: parsedRows });
}

function normalizeTable(table: CsvTable): CsvTable {
  const colCount = Math.max(
    table.headers.length,
    ...table.rows.map((r) => r.length),
    1
  );
  const headers = Array.from(
    { length: colCount },
    (_, i) => table.headers[i] ?? `Col ${i + 1}`
  );
  const rows = table.rows.map((r) =>
    Array.from({ length: colCount }, (_, i) => r[i] ?? "")
  );
  return { delimiter: table.delimiter, headers, rows };
}

function escapeCsvCell(value: string, delimiter: CsvDelimiter): string {
  if (
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeCsv(
  table: CsvTable,
  overrideDelimiter?: CsvDelimiter
): string {
  const delim = overrideDelimiter ?? table.delimiter;
  const lines = [
    table.headers.map((h) => escapeCsvCell(h, delim)).join(delim),
    ...table.rows.map((r) => r.map((c) => escapeCsvCell(c, delim)).join(delim)),
  ];
  return lines.join("\n");
}

export function csvToMarkdownTable(table: CsvTable): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, "<br>");
  const headerLine = `| ${table.headers.map(esc).join(" | ")} |`;
  const sepLine = `| ${table.headers.map(() => "---").join(" | ")} |`;
  const bodyLines = table.rows.map((r) => `| ${r.map(esc).join(" | ")} |`);
  return [headerLine, sepLine, ...bodyLines].join("\n");
}

export function sortCsvByColumn(
  table: CsvTable,
  colIndex: number,
  options?: { descending?: boolean; numeric?: boolean }
): CsvTable {
  const desc = options?.descending ?? false;
  const numeric = options?.numeric ?? false;
  const rows = [...table.rows].sort((a, b) => {
    const va = a[colIndex] ?? "";
    const vb = b[colIndex] ?? "";
    let cmp: number;
    if (numeric) {
      const na = Number(va.replace(/,/g, ""));
      const nb = Number(vb.replace(/,/g, ""));
      const fa = Number.isFinite(na) && va.trim() !== "" ? na : Number.POSITIVE_INFINITY;
      const fb = Number.isFinite(nb) && vb.trim() !== "" ? nb : Number.POSITIVE_INFINITY;
      cmp = fa !== fb ? fa - fb : va.localeCompare(vb);
    } else {
      cmp = va.localeCompare(vb, undefined, { numeric: true });
    }
    return desc ? -cmp : cmp;
  });
  return { ...table, rows };
}

export function dedupCsvRows(
  table: CsvTable,
  colIndex: number | null = null
): { table: CsvTable; removed: number } {
  const seen = new Set<string>();
  const kept: string[][] = [];
  for (const row of table.rows) {
    const key =
      colIndex === null
        ? JSON.stringify(row)
        : (row[colIndex] ?? "");
    if (!seen.has(key)) {
      seen.add(key);
      kept.push(row);
    }
  }
  return {
    table: { ...table, rows: kept },
    removed: table.rows.length - kept.length,
  };
}

export function splitCsvColumn(
  table: CsvTable,
  colIndex: number,
  separator: string
): CsvTable {
  const sep = separator || " ";
  const splitRows = table.rows.map((r) => (r[colIndex] ?? "").split(sep));
  const maxParts = Math.max(2, ...splitRows.map((p) => p.length));
  const baseName = table.headers[colIndex] ?? `Col ${colIndex + 1}`;
  const newHeaders = [
    ...table.headers.slice(0, colIndex),
    ...Array.from({ length: maxParts }, (_, i) => `${baseName}_${i + 1}`),
    ...table.headers.slice(colIndex + 1),
  ];
  const newRows = table.rows.map((r, rIdx) => {
    const parts = splitRows[rIdx];
    const padded = Array.from({ length: maxParts }, (_, i) => parts[i] ?? "");
    return [...r.slice(0, colIndex), ...padded, ...r.slice(colIndex + 1)];
  });
  return { ...table, headers: newHeaders, rows: newRows };
}

export function mergeCsvColumns(
  table: CsvTable,
  colA: number,
  colB: number,
  glue: string
): CsvTable {
  if (colA === colB || colA < 0 || colB < 0 || colA >= table.headers.length || colB >= table.headers.length) {
    return table;
  }
  const first = Math.min(colA, colB);
  const second = Math.max(colA, colB);
  const mergedHeader = `${table.headers[colA]}${glue}${table.headers[colB]}`;
  const headers = table.headers
    .map((h, i) => (i === first ? mergedHeader : h))
    .filter((_, i) => i !== second);
  const rows = table.rows.map((r) =>
    r
      .map((c, i) => (i === first ? `${r[colA] ?? ""}${glue}${r[colB] ?? ""}` : c))
      .filter((_, i) => i !== second)
  );
  return { ...table, headers, rows };
}

export function filterCsvRows(
  rows: string[][],
  params: {
    query: string;
    columnIndex: number | null;
    isRegex?: boolean;
    invert?: boolean;
  }
): { row: string[]; originalIndex: number }[] {
  const q = params.query.trim();
  if (!q) {
    return rows.map((row, originalIndex) => ({ row, originalIndex }));
  }

  // Support numeric range queries like `>100`, `>=50`, `<10`, `<=20`, `=42` when targeting a column
  const numCmpMatch =
    !params.isRegex && params.columnIndex !== null
      ? q.match(/^(>=|<=|>|<|=)\s*(-?\d+(?:\.\d+)?)$/)
      : null;

  let regex: RegExp | null = null;
  if (params.isRegex) {
    try {
      regex = new RegExp(q, "i");
    } catch {
      return [];
    }
  }
  const lowered = q.toLowerCase();

  const matchesCell = (val: string): boolean => {
    if (numCmpMatch) {
      const op = numCmpMatch[1];
      const rhs = Number(numCmpMatch[2]);
      const lhs = Number(val.replace(/,/g, ""));
      if (!Number.isFinite(lhs) || val.trim() === "") return false;
      if (op === ">") return lhs > rhs;
      if (op === ">=") return lhs >= rhs;
      if (op === "<") return lhs < rhs;
      if (op === "<=") return lhs <= rhs;
      return lhs === rhs;
    }
    if (regex) return regex.test(val);
    return val.toLowerCase().includes(lowered);
  };

  const out: { row: string[]; originalIndex: number }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rawMatch =
      params.columnIndex !== null
        ? matchesCell(row[params.columnIndex] ?? "")
        : row.some(matchesCell);
    if (params.invert ? !rawMatch : rawMatch) {
      out.push({ row, originalIndex: i });
    }
  }
  return out;
}

export function computeColumnStats(rows: string[][], colIndex: number): ColumnStats {
  const values = rows.map((r) => r[colIndex] ?? "");
  const nonEmptyValues = values.filter((v) => v.trim().length > 0);
  const unique = new Set(nonEmptyValues).size;

  let numericCount = 0;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const v of nonEmptyValues) {
    const cleaned = v.replace(/,/g, "").trim();
    const num = Number(cleaned);
    if (cleaned.length > 0 && Number.isFinite(num)) {
      numericCount++;
      sum += num;
      if (num < min) min = num;
      if (num > max) max = num;
    }
  }

  return {
    total: rows.length,
    nonEmpty: nonEmptyValues.length,
    unique,
    numericCount,
    sum: numericCount > 0 ? sum : null,
    avg: numericCount > 0 ? sum / numericCount : null,
    min: numericCount > 0 ? min : null,
    max: numericCount > 0 ? max : null,
  };
}

/**
 * Extract the first CSV code block or Markdown table from a Markdown note,
 * falling back to parsing the raw note text directly.
 */
export function extractTableFromMarkdown(markdown: string): string {
  const csvFence = markdown.match(/```(?:csv|tsv)\s*\n([\s\S]*?)```/i);
  if (csvFence?.[1]?.trim()) return csvFence[1].trim();

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i + 1 < lines.length; i++) {
    if (
      lines[i].trim().startsWith("|") &&
      /^\|?[\s:-]+\|/.test(lines[i + 1].trim())
    ) {
      const tableLines = [lines[i], lines[i + 1]];
      let j = i + 2;
      while (j < lines.length && lines[j].trim().startsWith("|")) {
        tableLines.push(lines[j]);
        j++;
      }
      return tableLines.join("\n");
    }
  }
  return markdown;
}

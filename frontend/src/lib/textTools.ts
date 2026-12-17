/**
 * EmEditor-inspired text processing, line manipulation, encoding conversion,
 * and Batch Replace Scheme engine.
 */

export type SortMode =
  | "alpha-asc"
  | "alpha-desc"
  | "numeric-asc"
  | "numeric-desc"
  | "ip-asc"
  | "ip-desc"
  | "length-asc"
  | "length-desc"
  | "reverse"
  | "shuffle";

export type CaseMode =
  | "upper"
  | "lower"
  | "title"
  | "camel"
  | "snake"
  | "kebab";

export interface BatchReplaceRule {
  id: string;
  find: string;
  replace: string;
  isRegex: boolean;
  caseSensitive: boolean;
  enabled: boolean;
}

export interface BatchReplacePreset {
  id: string;
  name: string;
  description: string;
  rules: BatchReplaceRule[];
  builtin?: boolean;
}

export interface BatchReplaceReport {
  output: string;
  totalReplacements: number;
  ruleCounts: { ruleId: string; count: number; error?: string }[];
}

const BATCH_PRESETS_KEY = "docrun:batch-replace-presets:v1";

export const BUILTIN_BATCH_PRESETS: BatchReplacePreset[] = [
  {
    id: "builtin-md-clean",
    name: "Markdown 排版清洗",
    description: "清除行尾多余空格、压缩 3 个以上空行、统一列表符号",
    builtin: true,
    rules: [
      { id: "r1", find: "[ \\t]+$", replace: "", isRegex: true, caseSensitive: true, enabled: true },
      { id: "r2", find: "\\n{3,}", replace: "\n\n", isRegex: true, caseSensitive: true, enabled: true },
      { id: "r3", find: "^\\*\\s+", replace: "- ", isRegex: true, caseSensitive: true, enabled: true },
    ],
  },
  {
    id: "builtin-log-mask",
    name: "日志敏感信息脱敏",
    description: "自动遮蔽 IPv4 地址、邮箱和 Bearer Token",
    builtin: true,
    rules: [
      {
        id: "r1",
        find: "\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b",
        replace: "[IP_REDACTED]",
        isRegex: true,
        caseSensitive: true,
        enabled: true,
      },
      {
        id: "r2",
        find: "[\\w.+-]+@[\\w-]+\\.[\\w.-]+",
        replace: "[EMAIL_REDACTED]",
        isRegex: true,
        caseSensitive: false,
        enabled: true,
      },
      {
        id: "r3",
        find: "(Bearer\\s+)[A-Za-z0-9._-]+",
        replace: "$1[TOKEN_REDACTED]",
        isRegex: true,
        caseSensitive: false,
        enabled: true,
      },
    ],
  },
  {
    id: "builtin-cn-punct",
    name: "中英文标点与空格规范化",
    description: "将常见中文全角数字/字母转半角并清理多余空格",
    builtin: true,
    rules: [
      { id: "r1", find: "，\\s+", replace: "，", isRegex: true, caseSensitive: true, enabled: true },
      { id: "r2", find: "。\\s+", replace: "。", isRegex: true, caseSensitive: true, enabled: true },
      { id: "r3", find: " {2,}", replace: " ", isRegex: true, caseSensitive: true, enabled: true },
    ],
  },
];

export function loadBatchPresets(): BatchReplacePreset[] {
  try {
    const raw = localStorage.getItem(BATCH_PRESETS_KEY);
    if (!raw) return [...BUILTIN_BATCH_PRESETS];
    const custom = JSON.parse(raw) as BatchReplacePreset[];
    if (!Array.isArray(custom)) return [...BUILTIN_BATCH_PRESETS];
    return [...BUILTIN_BATCH_PRESETS, ...custom.filter((p) => !p.builtin)];
  } catch {
    return [...BUILTIN_BATCH_PRESETS];
  }
}

export function saveCustomBatchPreset(preset: Omit<BatchReplacePreset, "id">): BatchReplacePreset[] {
  const all = loadBatchPresets();
  const customOnly = all.filter((p) => !p.builtin);
  const next: BatchReplacePreset = {
    ...preset,
    id: `custom-${Date.now()}`,
    builtin: false,
  };
  const updatedCustom = [...customOnly, next];
  try {
    localStorage.setItem(BATCH_PRESETS_KEY, JSON.stringify(updatedCustom));
  } catch {
    // ignore storage quota errors
  }
  return [...BUILTIN_BATCH_PRESETS, ...updatedCustom];
}

export function deleteCustomBatchPreset(id: string): BatchReplacePreset[] {
  const customOnly = loadBatchPresets().filter((p) => !p.builtin && p.id !== id);
  try {
    localStorage.setItem(BATCH_PRESETS_KEY, JSON.stringify(customOnly));
  } catch {
    // ignore
  }
  return [...BUILTIN_BATCH_PRESETS, ...customOnly];
}

// --- Line Operations ---

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split("\n");
}

function parseLeadingNumber(line: string): number {
  const m = line.trim().match(/^[-+]?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
}

function parseIpv4Score(line: string): number {
  const m = line.match(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/);
  if (!m) return Number.POSITIVE_INFINITY;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((p) => p > 255)) return Number.POSITIVE_INFINITY;
  return ((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3];
}

export function sortLines(text: string, mode: SortMode, caseSensitive = false): string {
  const lines = splitLines(text);
  if (mode === "reverse") {
    return lines.reverse().join("\n");
  }
  if (mode === "shuffle") {
    for (let i = lines.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [lines[i], lines[j]] = [lines[j], lines[i]];
    }
    return lines.join("\n");
  }
  const cmp = (a: string, b: string): number => {
    switch (mode) {
      case "alpha-asc":
      case "alpha-desc": {
        const ka = caseSensitive ? a : a.toLowerCase();
        const kb = caseSensitive ? b : b.toLowerCase();
        return ka.localeCompare(kb, undefined, { numeric: false });
      }
      case "numeric-asc":
      case "numeric-desc": {
        const na = parseLeadingNumber(a);
        const nb = parseLeadingNumber(b);
        return na !== nb ? na - nb : a.localeCompare(b);
      }
      case "ip-asc":
      case "ip-desc": {
        const ia = parseIpv4Score(a);
        const ib = parseIpv4Score(b);
        return ia !== ib ? ia - ib : a.localeCompare(b);
      }
      case "length-asc":
      case "length-desc":
        return a.length !== b.length ? a.length - b.length : a.localeCompare(b);
      default:
        return 0;
    }
  };
  const desc = mode.endsWith("-desc");
  lines.sort((a, b) => (desc ? -cmp(a, b) : cmp(a, b)));
  return lines.join("\n");
}

export function deduplicateLines(
  text: string,
  options?: { caseSensitive?: boolean; keepOnlyDuplicates?: boolean }
): { output: string; removedCount: number } {
  const lines = splitLines(text);
  const caseSensitive = options?.caseSensitive ?? true;
  if (options?.keepOnlyDuplicates) {
    const counts = new Map<string, number>();
    for (const l of lines) {
      const k = caseSensitive ? l : l.toLowerCase();
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const emitted = new Set<string>();
    const kept: string[] = [];
    for (const l of lines) {
      const k = caseSensitive ? l : l.toLowerCase();
      if ((counts.get(k) ?? 0) > 1 && !emitted.has(k)) {
        emitted.add(k);
        kept.push(l);
      }
    }
    return { output: kept.join("\n"), removedCount: lines.length - kept.length };
  }

  const seen = new Set<string>();
  const kept: string[] = [];
  for (const l of lines) {
    const k = caseSensitive ? l : l.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      kept.push(l);
    }
  }
  return { output: kept.join("\n"), removedCount: lines.length - kept.length };
}

export function removeEmptyLines(text: string, trimWhitespace = true): string {
  return splitLines(text)
    .filter((l) => (trimWhitespace ? l.trim().length > 0 : l.length > 0))
    .join("\n");
}

export function trimLines(text: string, mode: "both" | "start" | "end" = "both"): string {
  return splitLines(text)
    .map((l) =>
      mode === "start" ? l.trimStart() : mode === "end" ? l.trimEnd() : l.trim()
    )
    .join("\n");
}

export function addPrefixSuffix(text: string, prefix: string, suffix: string, skipEmpty = false): string {
  return splitLines(text)
    .map((l) => (skipEmpty && !l.trim() ? l : `${prefix}${l}${suffix}`))
    .join("\n");
}

export function addLineNumbers(
  text: string,
  options?: { start?: number; step?: number; padWidth?: number; separator?: string }
): string {
  const start = options?.start ?? 1;
  const step = options?.step ?? 1;
  const padWidth = options?.padWidth ?? 0;
  const sep = options?.separator ?? ". ";
  return splitLines(text)
    .map((l, idx) => {
      const n = String(start + idx * step);
      const formatted = padWidth > 0 ? n.padStart(padWidth, "0") : n;
      return `${formatted}${sep}${l}`;
    })
    .join("\n");
}

export function filterLines(
  text: string,
  query: string,
  options?: { isRegex?: boolean; caseSensitive?: boolean; invert?: boolean }
): { output: string; matchedCount: number; totalLines: number } {
  const lines = splitLines(text);
  if (!query) {
    return { output: text, matchedCount: lines.length, totalLines: lines.length };
  }
  const caseSensitive = options?.caseSensitive ?? false;
  const invert = options?.invert ?? false;
  let matcher: (line: string) => boolean;
  if (options?.isRegex) {
    const re = new RegExp(query, caseSensitive ? "" : "i");
    matcher = (l) => re.test(l);
  } else {
    const q = caseSensitive ? query : query.toLowerCase();
    matcher = (l) => (caseSensitive ? l : l.toLowerCase()).includes(q);
  }
  const kept = lines.filter((l) => (invert ? !matcher(l) : matcher(l)));
  return { output: kept.join("\n"), matchedCount: kept.length, totalLines: lines.length };
}

export function extractMatches(
  text: string,
  pattern: string,
  options?: { isRegex?: boolean; caseSensitive?: boolean; uniqueOnly?: boolean }
): string[] {
  if (!pattern) return [];
  const flags = options?.caseSensitive ? "gm" : "gim";
  const src = options?.isRegex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(src, flags);
  const found: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    found.push(m[0]);
    if (m[0].length === 0) re.lastIndex++;
  }
  return options?.uniqueOnly ? Array.from(new Set(found)) : found;
}

// --- Batch Replace ---

export function runBatchReplace(text: string, rules: BatchReplaceRule[]): BatchReplaceReport {
  let current = text;
  let totalReplacements = 0;
  const ruleCounts: { ruleId: string; count: number; error?: string }[] = [];

  for (const rule of rules) {
    if (!rule.enabled || !rule.find) {
      ruleCounts.push({ ruleId: rule.id, count: 0 });
      continue;
    }
    try {
      const flags = rule.caseSensitive ? "gm" : "gim";
      const source = rule.isRegex
        ? rule.find
        : rule.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(source, flags);
      let count = 0;
      const replacement = rule.isRegex
        ? rule.replace
            .replace(/\\n/g, "\n")
            .replace(/\\t/g, "\t")
        : rule.replace;
      current = current.replace(re, (...args) => {
        count++;
        if (!rule.isRegex) return replacement;
        // Support $1..$9 capture groups and $& full match
        const fullMatch = args[0] as string;
        const groups = args.slice(1, -2) as (string | undefined)[];
        return replacement.replace(/\$(\$|&|\d+)/g, (_, token: string) => {
          if (token === "$") return "$";
          if (token === "&") return fullMatch;
          const idx = Number(token) - 1;
          return groups[idx] ?? "";
        });
      });
      totalReplacements += count;
      ruleCounts.push({ ruleId: rule.id, count });
    } catch (err) {
      ruleCounts.push({ ruleId: rule.id, count: 0, error: String(err) });
    }
  }

  return { output: current, totalReplacements, ruleCounts };
}

// --- Case, Width & Encoding Conversions ---

export function convertCase(text: string, mode: CaseMode): string {
  switch (mode) {
    case "upper":
      return text.toUpperCase();
    case "lower":
      return text.toLowerCase();
    case "title":
      return text.replace(/\b([a-zA-Z])([a-zA-Z]*)/g, (_, first: string, rest: string) => {
        return first.toUpperCase() + rest.toLowerCase();
      });
    case "camel":
      return splitLines(text)
        .map((line) =>
          line.replace(/[a-zA-Z0-9_-]+/g, (word) => {
            if (!word.includes("_") && !word.includes("-")) return word;
            return word
              .toLowerCase()
              .replace(/[-_]+([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
          })
        )
        .join("\n");
    case "snake":
      return text
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/-/g, "_")
        .toLowerCase();
    case "kebab":
      return text
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
        .replace(/_/g, "-")
        .toLowerCase();
  }
}

export function toHalfWidth(text: string): string {
  return text.replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  ).replace(/\u3000/g, " ");
}

export function toFullWidth(text: string): string {
  return text.replace(/[\x21-\x7E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) + 0xfee0)
  ).replace(/ /g, "\u3000");
}

export function convertLineEndings(text: string, eol: "LF" | "CRLF"): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return eol === "CRLF" ? normalized.replace(/\n/g, "\r\n") : normalized;
}

export function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function encodeHtmlEntities(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function escapeUnicode(text: string): string {
  return Array.from(text)
    .map((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp <= 0x7f) return ch;
      if (cp <= 0xffff) return `\\u${cp.toString(16).padStart(4, "0")}`;
      return `\\u{${cp.toString(16)}}`;
    })
    .join("");
}

export function unescapeUnicode(text: string): string {
  return text
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    );
}

export function formatJsonText(text: string, minify = false): string {
  const parsed = JSON.parse(text);
  return minify ? JSON.stringify(parsed) : JSON.stringify(parsed, null, 2);
}

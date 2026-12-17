/**
 * EmEditor-inspired JavaScript Macro Engine & Macro Library.
 * Runs reusable JS scripts against the active document with a clean `doc` API.
 */

export interface SavedMacro {
  id: string;
  name: string;
  description: string;
  code: string;
  builtin?: boolean;
  updatedAt: number;
}

export interface MacroRunResult {
  ok: boolean;
  outputText: string;
  changed: boolean;
  logs: string[];
  error?: string;
  elapsedMs: number;
}

const MACROS_STORAGE_KEY = "docrun:js-macros:v1";

export const BUILTIN_MACROS: SavedMacro[] = [
  {
    id: "builtin-extract-urls",
    name: "提取所有 URL 链接",
    description: "扫描文档中的所有 http/https 链接，去重后生成 Markdown 列表",
    builtin: true,
    updatedAt: 0,
    code: `// 提取所有去重后的 URL 并输出为列表
const matches = doc.text.match(/https?:\\/\\/[^\\s)\\]>"']+/g) || [];
const unique = Array.from(new Set(matches));
doc.log(\`共提取到 \${unique.length} 个唯一链接\`);
if (unique.length > 0) {
  doc.text = unique.map((u, i) => \`\${i + 1}. <\${u}>\`).join("\\n");
}
`,
  },
  {
    id: "builtin-extract-emails",
    name: "提取并排序邮箱地址",
    description: "提取正文中的所有 Email，去重并按字母升序排列",
    builtin: true,
    updatedAt: 0,
    code: `const matches = doc.text.match(/[\\w.+-]+@[\\w-]+\\.[\\w.-]+/g) || [];
const unique = Array.from(new Set(matches.map(s => s.toLowerCase()))).sort();
doc.log(\`提取到 \${unique.length} 个邮箱\`);
if (unique.length > 0) {
  doc.text = unique.join("\\n");
}
`,
  },
  {
    id: "builtin-word-freq",
    name: "统计高频词 Top 20",
    description: "统计中英文词频并在末尾追加 Markdown 统计表格",
    builtin: true,
    updatedAt: 0,
    code: `const tokens = doc.text.toLowerCase().match(/[a-z0-9_]{2,}|[\\u4e00-\\u9fff]{2,}/g) || [];
const freq = new Map();
for (const tok of tokens) freq.set(tok, (freq.get(tok) || 0) + 1);
const top = Array.from(freq.entries()).sort((a, b) => b[1] - a[1]).slice(0, 20);
doc.log(\`总词数: \${tokens.length}, 唯一词: \${freq.size}\`);
const table = [
  "\\n\\n## 词频统计 Top 20\\n",
  "| 排名 | 词汇 | 次数 |",
  "| --- | --- | --- |",
  ...top.map(([w, c], i) => \`| \${i + 1} | \${w} | \${c} |\`),
].join("\\n");
doc.text = doc.text.trimEnd() + table + "\\n";
`,
  },
  {
    id: "builtin-clean-sort-dedup",
    name: "去空行 + 去重 + 升序排列",
    description: "一键数据清洗：修剪首尾空格、移除空行、去重并排序",
    builtin: true,
    updatedAt: 0,
    code: `const before = doc.lines.length;
doc.trimLines();
doc.filterLines(line => line.length > 0);
doc.dedup();
doc.sortLines();
doc.log(\`清洗完成：\${before} 行 → \${doc.lines.length} 行\`);
`,
  },
  {
    id: "builtin-wrap-checkboxes",
    name: "每行转为待办任务列表",
    description: "把非空文本行批量转换为 Markdown `- [ ] ` 待办清单",
    builtin: true,
    updatedAt: 0,
    code: `doc.mapLines(line => {
  const t = line.trim();
  if (!t || /^[-*]\\s+\\[[ xX]\\]/.test(t)) return line;
  return \`- [ ] \${t.replace(/^[-*+]\\s+/, "")}\`;
});
doc.log("已将列表转换为待办清单");
`,
  },
];

export function loadSavedMacros(): SavedMacro[] {
  try {
    const raw = localStorage.getItem(MACROS_STORAGE_KEY);
    if (!raw) return [...BUILTIN_MACROS];
    const parsed = JSON.parse(raw) as SavedMacro[];
    if (!Array.isArray(parsed)) return [...BUILTIN_MACROS];
    return [...BUILTIN_MACROS, ...parsed.filter((m) => !m.builtin)];
  } catch {
    return [...BUILTIN_MACROS];
  }
}

export function saveUserMacro(
  macro: Omit<SavedMacro, "id" | "updatedAt"> & { id?: string }
): SavedMacro[] {
  const customOnly = loadSavedMacros().filter((m) => !m.builtin);
  const now = Date.now();
  let updated: SavedMacro[];
  if (macro.id && customOnly.some((m) => m.id === macro.id)) {
    updated = customOnly.map((m) =>
      m.id === macro.id
        ? { ...m, name: macro.name, description: macro.description, code: macro.code, updatedAt: now }
        : m
    );
  } else {
    updated = [
      ...customOnly,
      {
        id: `macro-${now}`,
        name: macro.name,
        description: macro.description,
        code: macro.code,
        builtin: false,
        updatedAt: now,
      },
    ];
  }
  try {
    localStorage.setItem(MACROS_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // ignore storage errors
  }
  return [...BUILTIN_MACROS, ...updated];
}

export function deleteUserMacro(id: string): SavedMacro[] {
  const customOnly = loadSavedMacros().filter((m) => !m.builtin && m.id !== id);
  try {
    localStorage.setItem(MACROS_STORAGE_KEY, JSON.stringify(customOnly));
  } catch {
    // ignore
  }
  return [...BUILTIN_MACROS, ...customOnly];
}

/**
 * Execute a JavaScript macro synchronously against `inputText` using the EmEditor-like `doc` API.
 */
export function runJsMacro(code: string, inputText: string): MacroRunResult {
  const started = performance.now();
  const logs: string[] = [];
  let currentText = inputText.replace(/\r\n/g, "\n");

  const doc = {
    get text() {
      return currentText;
    },
    set text(next: string) {
      currentText = String(next ?? "");
    },
    get lines(): string[] {
      return currentText.split("\n");
    },
    set lines(arr: string[]) {
      currentText = Array.isArray(arr) ? arr.map(String).join("\n") : currentText;
    },
    replace(pattern: string | RegExp, replacement: string) {
      currentText = currentText.replace(pattern, replacement);
      return doc;
    },
    replaceAll(pattern: string | RegExp, replacement: string) {
      if (typeof pattern === "string") {
        currentText = currentText.split(pattern).join(replacement);
      } else {
        const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
        currentText = currentText.replace(new RegExp(pattern.source, flags), replacement);
      }
      return doc;
    },
    mapLines(fn: (line: string, index: number) => string) {
      currentText = currentText.split("\n").map(fn).join("\n");
      return doc;
    },
    filterLines(fn: (line: string, index: number) => boolean) {
      currentText = currentText.split("\n").filter(fn).join("\n");
      return doc;
    },
    sortLines(compareFn?: (a: string, b: string) => number) {
      const arr = currentText.split("\n");
      arr.sort(compareFn ?? ((a, b) => a.localeCompare(b)));
      currentText = arr.join("\n");
      return doc;
    },
    dedup() {
      const seen = new Set<string>();
      currentText = currentText
        .split("\n")
        .filter((l) => {
          if (seen.has(l)) return false;
          seen.add(l);
          return true;
        })
        .join("\n");
      return doc;
    },
    trimLines() {
      currentText = currentText
        .split("\n")
        .map((l) => l.trim())
        .join("\n");
      return doc;
    },
    append(str: string) {
      currentText += String(str);
      return doc;
    },
    prepend(str: string) {
      currentText = String(str) + currentText;
      return doc;
    },
    log(...args: unknown[]) {
      logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    },
  };

  try {
    // Pass shadowed globals (`window`, `document`, `fetch`) as undefined for basic macro safety
    const fn = new Function(
      "doc",
      "window",
      "document",
      "fetch",
      "localStorage",
      `"use strict";\n${code}`
    );
    fn(doc, undefined, undefined, undefined, undefined);
    const elapsedMs = Math.max(0, Math.round(performance.now() - started));
    return {
      ok: true,
      outputText: currentText,
      changed: currentText !== inputText.replace(/\r\n/g, "\n"),
      logs,
      elapsedMs,
    };
  } catch (err) {
    const elapsedMs = Math.max(0, Math.round(performance.now() - started));
    return {
      ok: false,
      outputText: inputText,
      changed: false,
      logs,
      error: err instanceof Error ? err.message : String(err),
      elapsedMs,
    };
  }
}

export interface RecordedStep {
  label: string;
  jsLine: string;
}

export function generateMacroFromSteps(steps: RecordedStep[]): string {
  if (steps.length === 0) {
    return "// 录制的宏脚本\ndoc.log('暂无操作步骤');\n";
  }
  return [
    "// 由 DocRun 宏录制器自动生成",
    ...steps.map((s) => `// ${s.label}\n${s.jsLine}`),
    `doc.log("已按顺序执行 ${steps.length} 个录制步骤");`,
  ].join("\n");
}

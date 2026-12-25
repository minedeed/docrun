import katex from "katex";
import {
  exportSaveFile,
  isMobilePlatform,
  loadVaultAssetDataUrl,
  readVaultNote,
  type NoteEntry,
} from "./ipc";
import { markdownToHtml } from "./markdown";
import { codeOutputKey, type CodeRunSnapshot } from "../store/docrunStore";

function safeDecodeImagePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function buildAssetCandidatePaths(
  noteRelPath: string | null | undefined,
  rawSrc: string
): string[] {
  const decoded = safeDecodeImagePath(rawSrc.trim()).replace(/^\.\//, "");
  const out: string[] = [];

  if (noteRelPath && noteRelPath.includes("/")) {
    const noteDirParts = noteRelPath
      .slice(0, noteRelPath.lastIndexOf("/"))
      .split("/")
      .filter(Boolean);
    const stack = [...noteDirParts];
    let escaped = false;
    for (const seg of decoded.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (stack.length === 0) {
          escaped = true;
          break;
        }
        stack.pop();
      } else {
        stack.push(seg);
      }
    }
    if (!escaped && stack.length > 0) {
      out.push(stack.join("/"));
    }
  }

  if (!decoded.startsWith("..") && !out.includes(decoded)) {
    out.push(decoded);
  }
  return out;
}

function isExternalOrInlineUrl(src: string): boolean {
  const s = src.trim().toLowerCase();
  return (
    !s ||
    s.startsWith("data:") ||
    s.startsWith("blob:") ||
    s.startsWith("http://") ||
    s.startsWith("https://") ||
    s.startsWith("//")
  );
}

/**
 * Inline local Vault image references (`![alt](assets/...)` and `<img src="...">`)
 * as self-contained `data:image/...;base64,...` URIs while leaving fenced code blocks untouched.
 */
export async function inlineMarkdownImagesAsBase64(
  markdown: string,
  noteRelPath?: string | null,
  resolveDataUrl: (relPath: string) => Promise<string | null> = loadVaultAssetDataUrl
): Promise<string> {
  if (!markdown.includes("![") && !/<img\b/i.test(markdown)) {
    return markdown;
  }

  const cache = new Map<string, string | null>();
  const resolveSrc = async (rawSrc: string): Promise<string | null> => {
    const clean = rawSrc.trim().replace(/^<|>$/g, "");
    if (isExternalOrInlineUrl(clean)) return null;
    if (cache.has(clean)) return cache.get(clean) ?? null;

    const candidates = buildAssetCandidatePaths(noteRelPath, clean);
    for (const cand of candidates) {
      try {
        const dataUrl = await resolveDataUrl(cand);
        if (dataUrl) {
          cache.set(clean, dataUrl);
          return dataUrl;
        }
      } catch {
        // try next candidate
      }
    }
    cache.set(clean, null);
    return null;
  };

  // Split out fenced code blocks so example Markdown inside ```...``` is never mutated
  const fenceRegex = /(^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[ \t]*$)/gm;
  const parts = markdown.split(fenceRegex);
  // Note: String.split with 2 capturing groups yields [plain, fullFence, fenceChars, plain, ...]
  const rebuilt: string[] = [];

  for (let i = 0; i < parts.length; i += 3) {
    let segment = parts[i] ?? "";

    // 1) Standard Markdown images: ![alt](url "optional title") or ![alt](<url with spaces>)
    const mdImgRegex =
      /!\[([^\]]*)\]\((\s*(?:<[^>]+>|[^\s)]+))(\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
    const mdMatches = Array.from(segment.matchAll(mdImgRegex));
    if (mdMatches.length > 0) {
      let cursor = 0;
      let nextSeg = "";
      for (const m of mdMatches) {
        const idx = m.index ?? 0;
        const full = m[0];
        const alt = m[1] ?? "";
        const rawTarget = (m[2] ?? "").trim();
        const titlePart = m[3] ?? "";
        nextSeg += segment.slice(cursor, idx);
        const dataUrl = await resolveSrc(rawTarget);
        nextSeg += dataUrl ? `![${alt}](${dataUrl}${titlePart})` : full;
        cursor = idx + full.length;
      }
      nextSeg += segment.slice(cursor);
      segment = nextSeg;
    }

    // 2) HTML <img ... src="..."> tags
    const htmlImgRegex = /(<img\b[^>]*?\bsrc=)(["'])([^"']+)\2/gi;
    const htmlMatches = Array.from(segment.matchAll(htmlImgRegex));
    if (htmlMatches.length > 0) {
      let cursor = 0;
      let nextSeg = "";
      for (const m of htmlMatches) {
        const idx = m.index ?? 0;
        const full = m[0];
        const prefix = m[1];
        const quote = m[2];
        const rawSrc = m[3];
        nextSeg += segment.slice(cursor, idx);
        const dataUrl = await resolveSrc(rawSrc);
        nextSeg += dataUrl ? `${prefix}${quote}${dataUrl}${quote}` : full;
        cursor = idx + full.length;
      }
      nextSeg += segment.slice(cursor);
      segment = nextSeg;
    }

    rebuilt.push(segment);
    if (i + 1 < parts.length && parts[i + 1] !== undefined) {
      rebuilt.push(parts[i + 1]);
    }
  }

  return rebuilt.join("");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Optionally embed latest sandbox run outputs right after matching fenced code blocks
 * so exported Markdown preserves both code and verified execution results cleanly.
 */
export function buildMarkdownWithOutputs(
  markdown: string,
  codeOutputs: Record<string, CodeRunSnapshot>,
  includeOutputs: boolean
): string {
  if (!includeOutputs || Object.keys(codeOutputs).length === 0) {
    return markdown;
  }

  return markdown.replace(
    /^([ \t]*)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\1\2[ \t]*$/gm,
    (fullMatch, _indent: string, _fence: string, info: string, body: string) => {
      const lang = info.trim().split(/\s+/)[0] ?? "";
      if (!lang || lang.toLowerCase() === "mermaid") return fullMatch;
      const snap = codeOutputs[codeOutputKey(lang, body)];
      if (!snap || (!snap.stdout.trim() && !snap.stderr.trim())) {
        return fullMatch;
      }

      const combined = [
        snap.stdout.trimEnd(),
        snap.stderr.trimEnd() ? `[stderr]\n${snap.stderr.trimEnd()}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const statusText =
        snap.exitCode === 0
          ? `exit 0 · ${snap.elapsedMs}ms`
          : `exit ${snap.exitCode ?? "?"} · ${snap.elapsedMs}ms`;

      return `${fullMatch}\n\n> **运行输出**（\`${statusText}\`）\n>\n> \`\`\`text\n${combined
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join("\n")}\n> \`\`\``;
    }
  );
}

/**
 * Render Markdown + KaTeX math (+ optional code outputs) into a clean, self-contained HTML document.
 */
export function buildStandaloneHtml(params: {
  title: string;
  markdown: string;
  codeOutputs?: Record<string, CodeRunSnapshot>;
  includeOutputs?: boolean;
}): string {
  const md = buildMarkdownWithOutputs(
    params.markdown,
    params.codeOutputs ?? {},
    Boolean(params.includeOutputs)
  );
  let bodyHtml = markdownToHtml(md);

  // Render KaTeX nodes into static HTML math markup so the exported HTML displays math cleanly offline
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(
      `<div id="root">${bodyHtml}</div>`,
      "text/html"
    );
    const root = doc.getElementById("root");
    if (root) {
      root.querySelectorAll('div[data-type="math-block"]').forEach((el) => {
        const latex = el.getAttribute("data-latex") || el.textContent || "";
        el.innerHTML = katex.renderToString(latex, {
          displayMode: true,
          throwOnError: false,
          output: "mathml",
        });
      });
      root.querySelectorAll('span[data-type="math-inline"]').forEach((el) => {
        const latex = el.getAttribute("data-latex") || el.textContent || "";
        el.innerHTML = katex.renderToString(latex, {
          displayMode: false,
          throwOnError: false,
          output: "mathml",
        });
      });
      bodyHtml = root.innerHTML;
    }
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.title)} — DocRun</title>
  <style>
    :root { color-scheme: light; }
    body {
      max-width: 820px;
      margin: 2.5rem auto;
      padding: 0 1.5rem 4rem;
      font-family: "Inter", "Noto Sans CJK SC", "PingFang SC", system-ui, -apple-system, sans-serif;
      line-height: 1.78;
      color: #0f172a;
      background: #ffffff;
    }
    h1, h2, h3 { line-height: 1.35; margin-top: 1.6em; color: #020617; }
    h1 { border-bottom: 1px solid #e2e8f0; padding-bottom: 0.35rem; }
    pre {
      background: #0f172a;
      color: #e2e8f0;
      padding: 1rem 1.2rem;
      border-radius: 0.65rem;
      overflow-x: auto;
      font-size: 0.9rem;
      line-height: 1.6;
    }
    code {
      font-family: "JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.88em;
    }
    p code, li code {
      background: #f1f5f9;
      color: #0369a1;
      padding: 0.12rem 0.35rem;
      border-radius: 0.3rem;
    }
    blockquote {
      margin: 1rem 0;
      padding: 0.45rem 1rem;
      border-left: 3px solid #0284c7;
      background: #f0f9ff;
      color: #334155;
      border-radius: 0 0.45rem 0.45rem 0;
    }
    table { width: 100%; border-collapse: collapse; margin: 1.2rem 0; }
    th, td { border: 1px solid #cbd5e1; padding: 0.5rem 0.75rem; text-align: left; }
    th { background: #f8fafc; font-weight: 600; }
    a { color: #0284c7; }
    div[data-type="math-block"] { margin: 1.2rem 0; text-align: center; overflow-x: auto; }
    footer {
      margin-top: 3rem;
      padding-top: 1rem;
      border-top: 1px solid #e2e8f0;
      font-size: 0.8rem;
      color: #64748b;
    }
  </style>
</head>
<body>
  <main>
${bodyHtml}
  </main>
  <footer>Exported by DocRun (docrun.ink)</footer>
</body>
</html>
`;
}

export async function exportNoteAsHtml(params: {
  noteTitle: string;
  noteRelPath?: string | null;
  markdown: string;
  codeOutputs: Record<string, CodeRunSnapshot>;
  includeOutputs?: boolean;
}): Promise<string | null> {
  const inlinedMd = await inlineMarkdownImagesAsBase64(
    params.markdown,
    params.noteRelPath
  );
  const html = buildStandaloneHtml({
    title: params.noteTitle,
    markdown: inlinedMd,
    codeOutputs: params.codeOutputs,
    includeOutputs: params.includeOutputs,
  });
  return exportSaveFile({
    defaultFilename: `${params.noteTitle}.html`,
    filterName: "HTML Document",
    extensions: ["html"],
    content: html,
    mimeType: "text/html;charset=utf-8",
  });
}

export async function exportNoteAsMarkdown(params: {
  noteTitle: string;
  noteRelPath?: string | null;
  markdown: string;
  codeOutputs: Record<string, CodeRunSnapshot>;
  includeOutputs: boolean;
  inlineImagesAsBase64?: boolean;
}): Promise<string | null> {
  const mdWithOutputs = buildMarkdownWithOutputs(
    params.markdown,
    params.codeOutputs,
    params.includeOutputs
  );
  const md =
    params.inlineImagesAsBase64 === false
      ? mdWithOutputs
      : await inlineMarkdownImagesAsBase64(mdWithOutputs, params.noteRelPath);
  return exportSaveFile({
    defaultFilename: `${params.noteTitle}${params.includeOutputs ? "-with-output" : ""}.md`,
    filterName: "Markdown",
    extensions: ["md"],
    content: md,
    mimeType: "text/markdown;charset=utf-8",
  });
}

export async function exportNoteAsPdf(fallbackParams?: {
  noteTitle: string;
  markdown: string;
  codeOutputs?: Record<string, CodeRunSnapshot>;
}): Promise<"printed" | "exported_html" | null> {
  if (!isMobilePlatform() && typeof window.print === "function") {
    window.print();
    return "printed";
  }
  if (!fallbackParams) return null;
  const html = buildStandaloneHtml({
    title: fallbackParams.noteTitle,
    markdown: fallbackParams.markdown,
    codeOutputs: fallbackParams.codeOutputs ?? {},
    includeOutputs: true,
  });
  const saved = await exportSaveFile({
    defaultFilename: `${fallbackParams.noteTitle}-printable.html`,
    filterName: "Printable HTML (Print to PDF)",
    extensions: ["html"],
    content: html,
    mimeType: "text/html;charset=utf-8",
  });
  return saved ? "exported_html" : null;
}

function flattenVaultEntries(entries: NoteEntry[]): NoteEntry[] {
  const out: NoteEntry[] = [];
  for (const e of entries) {
    if (e.is_dir) {
      out.push(...flattenVaultEntries(e.children));
    } else {
      out.push(e);
    }
  }
  return out;
}

/**
 * Batch-export the entire Vault into a single self-contained offline HTML notebook
 * with an interactive table-of-contents sidebar.
 */
export async function exportVaultBundleHtml(params: {
  vaultName: string;
  entries: NoteEntry[];
}): Promise<{ savedPath: string; noteCount: number } | null> {
  const notes = flattenVaultEntries(params.entries);
  const renderedNotes: Array<{ id: string; relPath: string; title: string; html: string }> = [];

  for (let i = 0; i < notes.length; i++) {
    const entry = notes[i];
    try {
      const md = await readVaultNote(entry.rel_path);
      const html = markdownToHtml(md);
      renderedNotes.push({
        id: `docrun-note-${i}`,
        relPath: entry.rel_path,
        title: entry.title,
        html,
      });
    } catch {
      // Skip unreadable files
    }
  }

  const tocHtml = renderedNotes
    .map(
      (n) =>
        `<li><a href="#${n.id}" title="${escapeHtml(n.relPath)}">${escapeHtml(n.title)}</a></li>`
    )
    .join("\n");

  const articlesHtml = renderedNotes
    .map(
      (n) => `<article id="${n.id}" class="vault-note">
  <div class="vault-note-path">${escapeHtml(n.relPath)}</div>
  ${n.html}
</article>`
    )
    .join("\n<hr />\n");

  const bundle = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.vaultName)} — DocRun 离线知识库合集</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; display: flex; min-height: 100vh; font-family: "Inter", "Noto Sans CJK SC", "PingFang SC", system-ui, sans-serif; color: #0f172a; background: #fff; }
    nav { width: 260px; flex-shrink: 0; border-right: 1px solid #e2e8f0; background: #f8fafc; padding: 1rem; position: sticky; top: 0; height: 100vh; overflow-y: auto; }
    nav h1 { font-size: 1rem; margin: 0 0 0.75rem; color: #0284c7; }
    nav ul { list-style: none; padding: 0; margin: 0; }
    nav li { margin: 0.25rem 0; }
    nav a { display: block; padding: 0.3rem 0.5rem; border-radius: 0.375rem; color: #334155; text-decoration: none; font-size: 0.85rem; }
    nav a:hover { background: #e0f2fe; color: #0369a1; }
    main { flex: 1; max-width: 860px; margin: 0 auto; padding: 2rem 1.75rem 4rem; line-height: 1.78; }
    .vault-note-path { font-family: monospace; font-size: 0.75rem; color: #64748b; margin-bottom: 0.5rem; }
    pre { background: #0f172a; color: #e2e8f0; padding: 1rem; border-radius: 0.5rem; overflow-x: auto; }
    code { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 0.88em; }
    table { width: 100%; border-collapse: collapse; margin: 1rem 0; }
    th, td { border: 1px solid #cbd5e1; padding: 0.45rem 0.65rem; text-align: left; }
    blockquote { margin: 1rem 0; padding: 0.45rem 1rem; border-left: 3px solid #0284c7; background: #f0f9ff; }
    hr { border: none; border-top: 1px solid #e2e8f0; margin: 3rem 0; }
    @media (max-width: 768px) { body { flex-direction: column; } nav { width: 100%; height: auto; position: static; border-right: none; border-bottom: 1px solid #e2e8f0; } }
  </style>
</head>
<body>
  <nav>
    <h1>${escapeHtml(params.vaultName)} (${renderedNotes.length})</h1>
    <ul>${tocHtml}</ul>
  </nav>
  <main>
    ${articlesHtml}
    <footer style="margin-top:3rem;font-size:0.8rem;color:#64748b">Exported ${renderedNotes.length} notes by DocRun (docrun.ink)</footer>
  </main>
</body>
</html>`;

  const savedPath = await exportSaveFile({
    defaultFilename: `${params.vaultName || "DocRunVault"}-bundle.html`,
    filterName: "Offline HTML Bundle",
    extensions: ["html"],
    content: bundle,
    mimeType: "text/html;charset=utf-8",
  });
  if (!savedPath) return null;
  return { savedPath, noteCount: renderedNotes.length };
}

import { marked } from "marked";

marked.setOptions({
  gfm: true,
  breaks: false,
});

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

interface ProtectedTokens {
  frontmatter: string | null;
  mathBlocks: string[];
  mathInlines: string[];
  wikilinks: { target: string; alias: string | null }[];
  detailsBlocks: { summary: string; body: string }[];
  tocCount: number;
  highlights: string[];
  footnotes: string[];
}

export function buildWikilinkHref(target: string, alias?: string | null): string {
  const base = `wikilink://${encodeURIComponent(target)}`;
  return alias ? `${base}?alias=${encodeURIComponent(alias)}` : base;
}

export function parseWikilinkHref(
  href: string
): { target: string; alias?: string } | null {
  if (!href.startsWith("wikilink://")) return null;
  const rest = href.slice("wikilink://".length);
  const [rawTarget, query] = rest.split("?");
  if (!rawTarget) return null;
  const target = decodeURIComponent(rawTarget);
  const alias = query ? new URLSearchParams(query).get("alias") ?? undefined : undefined;
  return { target, alias };
}

function preprocessMarkdown(markdown: string): {
  text: string;
  tokens: ProtectedTokens;
} {
  const tokens: ProtectedTokens = {
    frontmatter: null,
    mathBlocks: [],
    mathInlines: [],
    wikilinks: [],
    detailsBlocks: [],
    tocCount: 0,
    highlights: [],
    footnotes: [],
  };

  let bodyMarkdown = markdown;
  const fmMatch = bodyMarkdown.match(
    /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
  );
  if (fmMatch) {
    tokens.frontmatter = fmMatch[1].trim();
    bodyMarkdown = `DOCRUNFRONTMATTEREND\n\n${bodyMarkdown.slice(fmMatch[0].length)}`;
  }

  const segments = bodyMarkdown.split(
    /(^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*(?:`{3,}|~{3,})[ \t]*$)/gm
  );

  const processed = segments.map((seg, idx) => {
    if (idx % 2 === 1) return seg;

    let out = seg.replace(
      /(^|\n)[ \t]*\$\$([\s\S]+?)\$\$[ \t]*(?=\n|$)/g,
      (_m, lead: string, body: string) => {
        const id = tokens.mathBlocks.length;
        tokens.mathBlocks.push(body.trim());
        return `${lead}\n\nDOCRUNMATHBLOCK${id}END\n\n`;
      }
    );

    // Collapsible <details><summary>...</summary>...</details> blocks
    out = out.replace(
      /(^|\n)[ \t]*<details(?:\s+open)?>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>[ \t]*(?=\n|$)/gi,
      (_m, lead: string, summary: string, body: string) => {
        const id = tokens.detailsBlocks.length;
        tokens.detailsBlocks.push({
          summary: summary.trim() || "展开详情",
          body: body.trim(),
        });
        return `${lead}\n\nDOCRUNDETAILS${id}END\n\n`;
      }
    );

    // Auto Table of Contents marker: standalone `[TOC]` line
    out = out.replace(
      /(^|\n)[ \t]*\[TOC\][ \t]*(?=\n|$)/gi,
      (_m, lead: string) => {
        const id = tokens.tocCount++;
        return `${lead}\n\nDOCRUNTOC${id}END\n\n`;
      }
    );

    const inlineCodes: string[] = [];
    out = out.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1/g, (m) => {
      const id = inlineCodes.length;
      inlineCodes.push(m);
      return `DOCRUNINLINECODE${id}END`;
    });

    out = out.replace(
      /(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g,
      (_m, prefix: string, latex: string) => {
        const id = tokens.mathInlines.length;
        tokens.mathInlines.push(latex.trim());
        return `${prefix}DOCRUNMATHINLINE${id}END`;
      }
    );

    out = out.replace(
      /(^|[^!])\[\[([^[\]\n]+?)\]\]/g,
      (_m, prefix: string, inner: string) => {
        const parts = inner.split("|");
        const target = parts[0].trim();
        const alias = parts.length > 1 ? parts.slice(1).join("|").trim() : null;
        if (!target) return _m;
        const id = tokens.wikilinks.length;
        tokens.wikilinks.push({ target, alias: alias || null });
        return `${prefix}DOCRUNWIKILINK${id}END`;
      }
    );

    // Inline ==highlight== syntax
    out = out.replace(
      /(^|[^=\\])==([^=\n]+?)==(?!=)/g,
      (_m, prefix: string, inner: string) => {
        if (!inner.trim()) return _m;
        const id = tokens.highlights.length;
        tokens.highlights.push(inner);
        return `${prefix}DOCRUNHL${id}END`;
      }
    );

    // Inline [^footnote] references (excluding `[^id]:` definitions at line start)
    out = out.replace(
      /\[\^([a-zA-Z0-9_-]+)\](?!:)/g,
      (_m, fnId: string) => {
        const id = tokens.footnotes.length;
        tokens.footnotes.push(fnId);
        return `DOCRUNFN${id}END`;
      }
    );

    out = out.replace(
      /DOCRUNINLINECODE(\d+)END/g,
      (_m, idxStr: string) => inlineCodes[Number(idxStr)] ?? ""
    );

    return out;
  });

  return { text: processed.join(""), tokens };
}

function restoreTokensInHtml(html: string, tokens: ProtectedTokens): string {
  let out = html;

  if (tokens.frontmatter !== null) {
    const yaml = tokens.frontmatter;
    out = out.replace(
      /<p>\s*DOCRUNFRONTMATTEREND\s*<\/p>|DOCRUNFRONTMATTEREND/,
      `<div data-type="frontmatter" data-yaml="${escapeHtmlAttr(yaml)}">${escapeHtmlText(yaml)}</div>`
    );
  }

  out = out.replace(
    /<p>\s*DOCRUNMATHBLOCK(\d+)END\s*<\/p>|DOCRUNMATHBLOCK(\d+)END/g,
    (_m, i1: string | undefined, i2: string | undefined) => {
      const idx = Number(i1 ?? i2);
      const latex = tokens.mathBlocks[idx] ?? "";
      return `<div data-type="math-block" data-latex="${escapeHtmlAttr(latex)}">${escapeHtmlText(latex)}</div>`;
    }
  );

  out = out.replace(/DOCRUNMATHINLINE(\d+)END/g, (_m, i: string) => {
    const latex = tokens.mathInlines[Number(i)] ?? "";
    return `<span data-type="math-inline" data-latex="${escapeHtmlAttr(latex)}">${escapeHtmlText(latex)}</span>`;
  });

  out = out.replace(/DOCRUNWIKILINK(\d+)END/g, (_m, i: string) => {
    const wl = tokens.wikilinks[Number(i)];
    if (!wl) return "";
    const href = buildWikilinkHref(wl.target, wl.alias);
    const display = wl.alias || wl.target;
    const aliasAttr = wl.alias
      ? ` data-wikilink-alias="${escapeHtmlAttr(wl.alias)}"`
      : "";
    return `<a href="${escapeHtmlAttr(href)}" data-wikilink="${escapeHtmlAttr(wl.target)}"${aliasAttr} class="docrun-wikilink">${escapeHtmlText(display)}</a>`;
  });

  out = out.replace(
    /<p>\s*DOCRUNDETAILS(\d+)END\s*<\/p>|DOCRUNDETAILS(\d+)END/g,
    (_m, i1: string | undefined, i2: string | undefined) => {
      const idx = Number(i1 ?? i2);
      const d = tokens.detailsBlocks[idx];
      if (!d) return "";
      return `<div data-type="details-block" data-summary="${escapeHtmlAttr(d.summary)}" data-body="${escapeHtmlAttr(d.body)}">${escapeHtmlText(d.summary)}</div>`;
    }
  );

  out = out.replace(
    /<p>\s*DOCRUNTOC(\d+)END\s*<\/p>|DOCRUNTOC(\d+)END/g,
    () => `<div data-type="toc-block">[TOC]</div>`
  );

  out = out.replace(/DOCRUNHL(\d+)END/g, (_m, i: string) => {
    const text = tokens.highlights[Number(i)] ?? "";
    return `<mark class="docrun-md-highlight">${escapeHtmlText(text)}</mark>`;
  });

  out = out.replace(/DOCRUNFN(\d+)END/g, (_m, i: string) => {
    const fnId = tokens.footnotes[Number(i)] ?? "1";
    return `<sup data-type="footnote-ref" data-id="${escapeHtmlAttr(fnId)}" class="docrun-footnote-ref">[${escapeHtmlText(fnId)}]</sup>`;
  });

  return out;
}

/**
 * Pure string/JS Markdown -> raw HTML parser (zero DOM / Turndown dependency).
 * Runs inside the dedicated Web Worker sub-thread so parsing 100KB+ docs never blocks the UI thread.
 */
export function markdownToRawHtml(markdown: string): string {
  const { text, tokens } = preprocessMarkdown(markdown);
  const rawHtml = marked.parse(text, { async: false }) as string;
  return restoreTokensInHtml(rawHtml, tokens);
}

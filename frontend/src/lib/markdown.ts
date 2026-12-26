import TurndownService from "turndown";
// @ts-expect-error @joplin/turndown-plugin-gfm ships CJS without bundled d.ts
import { gfm } from "@joplin/turndown-plugin-gfm";
import {
  buildWikilinkHref,
  markdownToRawHtml,
  parseWikilinkHref,
} from "./markdownCore";

export { buildWikilinkHref, markdownToRawHtml, parseWikilinkHref };

export interface OutlineHeading {
  level: number;
  text: string;
  index: number;
}

/**
 * Lightweight DOM post-processing for GitHub Callouts (`> [!TIP]`) and GFM TaskList checkboxes.
 * Skips `DOMParser` completely (0ms) when neither construct is present in the HTML!
 */
export function postProcessMarkdownHtml(restoredHtml: string): string {
  const hasCallout = /\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(
    restoredHtml
  );
  const hasCheckbox = restoredHtml.includes('type="checkbox"');

  if (typeof DOMParser === "undefined" || (!hasCallout && !hasCheckbox)) {
    return restoredHtml;
  }

  const doc = new DOMParser().parseFromString(restoredHtml, "text/html");

  // Convert GitHub-style Callouts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`)
  if (hasCallout) {
    doc.querySelectorAll("blockquote").forEach((bq) => {
      const firstP = bq.querySelector(":scope > p");
      if (!firstP) return;
      const html = firstP.innerHTML.trimStart();
      const match = html.match(
        /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\s*\n|\s+)?([\s\S]*)$/i
      );
      if (!match) return;
      const kind = match[1].toLowerCase();
      const rest = match[2].trimStart();
      bq.setAttribute("data-callout", kind);
      if (rest) {
        firstP.innerHTML = rest;
      } else {
        firstP.remove();
      }
    });
  }

  // Convert GFM checkbox lists into TipTap TaskList/TaskItem DOM structure.
  if (hasCheckbox) {
    doc.querySelectorAll("ul").forEach((ul) => {
      const directItems = Array.from(ul.children).filter(
        (el) => el.tagName === "LI"
      );
      const hasCheckboxes = directItems.some((li) =>
        Boolean(
          li.querySelector(
            ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]'
          )
        )
      );
      if (!hasCheckboxes) return;

      ul.setAttribute("data-type", "taskList");
      for (const li of directItems) {
        const checkbox = li.querySelector(
          ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]'
        ) as HTMLInputElement | null;
        if (!checkbox) continue;
        const checked = checkbox.hasAttribute("checked");
        checkbox.remove();
        li.setAttribute("data-type", "taskItem");
        li.setAttribute("data-checked", checked ? "true" : "false");
        if (li.firstChild?.nodeType === Node.TEXT_NODE) {
          li.firstChild.textContent = (li.firstChild.textContent ?? "").replace(
            /^\s+/,
            ""
          );
        } else if (
          li.firstElementChild?.tagName === "P" &&
          li.firstElementChild.firstChild?.nodeType === Node.TEXT_NODE
        ) {
          li.firstElementChild.firstChild.textContent = (
            li.firstElementChild.firstChild.textContent ?? ""
          ).replace(/^\s+/, "");
        }
      }
    });
  }

  return doc.body.innerHTML;
}

/**
 * Convert standard CommonMark + GFM Markdown (plus KaTeX math & `[[WikiLinks]]`)
 * into TipTap-compatible HTML.
 */
export function markdownToHtml(markdown: string): string {
  return postProcessMarkdownHtml(markdownToRawHtml(markdown));
}

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    fence: "```",
    emDelimiter: "*",
    strongDelimiter: "**",
    blankReplacement: (_content, node) => {
      const el = node as HTMLElement;
      const dataType = el.getAttribute?.("data-type");
      if (dataType === "frontmatter") {
        const yaml = el.getAttribute("data-yaml") ?? "";
        return `---\n${yaml.trim()}\n---\n\n`;
      }
      if (dataType === "math-block") {
        const latex = el.getAttribute("data-latex") ?? "";
        return `\n\n$$\n${latex.trim()}\n$$\n\n`;
      }
      if (dataType === "math-inline") {
        const latex = el.getAttribute("data-latex") ?? "";
        return `$${latex.trim()}$`;
      }
      return (node as { isBlock?: boolean }).isBlock ? "\n\n" : "";
    },
  });

  td.use(gfm);

  // YAML Frontmatter -> ---\n...\n---
  td.addRule("tiptapFrontmatter", {
    filter: (node) =>
      node.nodeName === "DIV" &&
      (node as HTMLElement).getAttribute("data-type") === "frontmatter",
    replacement: (_content, node) => {
      const yaml = (node as HTMLElement).getAttribute("data-yaml") ?? "";
      return `---\n${yaml.trim()}\n---\n\n`;
    },
  });

  // Preserve readable Unicode relative image paths instead of `%E9%9D%A2...`
  td.addRule("cleanRelativeImage", {
    filter: "img",
    replacement: (_content, node) => {
      const el = node as HTMLElement;
      const alt = el.getAttribute("alt") ?? "";
      const rawSrc = el.getAttribute("src") ?? "";
      if (!rawSrc) return "";
      let src = rawSrc;
      if (!/^https?:\/\//i.test(src) && !src.startsWith("data:")) {
        try {
          src = decodeURIComponent(src);
        } catch {
          // keep original if malformed
        }
      }
      const title = el.getAttribute("title");
      const titlePart = title ? ` "${title}"` : "";
      return `![${alt}](${src}${titlePart})`;
    },
  });

  // KaTeX Block Math -> $$...$$
  td.addRule("tiptapMathBlock", {
    filter: (node) =>
      node.nodeName === "DIV" &&
      (node as HTMLElement).getAttribute("data-type") === "math-block",
    replacement: (_content, node) => {
      const latex = (node as HTMLElement).getAttribute("data-latex") ?? "";
      return `\n\n$$\n${latex.trim()}\n$$\n\n`;
    },
  });

  // KaTeX Inline Math -> $...$
  td.addRule("tiptapMathInline", {
    filter: (node) =>
      node.nodeName === "SPAN" &&
      (node as HTMLElement).getAttribute("data-type") === "math-inline",
    replacement: (_content, node) => {
      const latex = (node as HTMLElement).getAttribute("data-latex") ?? "";
      return `$${latex.trim()}$`;
    },
  });

  // Vault attachment card <a> -> [📎 name](assets/...)
  td.addRule("tiptapVaultAttachment", {
    filter: (node) =>
      node.nodeName === "A" &&
      (node as HTMLElement).getAttribute("data-vault-attachment") === "true",
    replacement: (content, node) => {
      const el = node as HTMLElement;
      let href = el.getAttribute("href") ?? "";
      if (href && !/^https?:\/\//i.test(href)) {
        try {
          href = decodeURIComponent(href);
        } catch {
          // keep original
        }
      }
      const rawName = (
        el.getAttribute("data-attachment-name") ||
        content ||
        href.split("/").pop() ||
        "附件"
      )
        .replace(/^\s*(?:📎|📄|📁)\s*/u, "")
        .trim();
      return href ? `[📎 ${rawName}](${href})` : content;
    },
  });

  // WikiLink <a> -> [[target]] or [[target|alias]]
  td.addRule("tiptapWikilink", {
    filter: (node) => {
      if (node.nodeName !== "A") return false;
      const el = node as HTMLElement;
      const href = el.getAttribute("href") ?? "";
      return el.hasAttribute("data-wikilink") || href.startsWith("wikilink://");
    },
    replacement: (content, node) => {
      const el = node as HTMLElement;
      const href = el.getAttribute("href") ?? "";
      const parsed = parseWikilinkHref(href);
      const target = el.getAttribute("data-wikilink") || parsed?.target || content;
      const aliasAttr = el.getAttribute("data-wikilink-alias") || parsed?.alias;
      const label = content.trim();
      if (aliasAttr && aliasAttr !== target) {
        return `[[${target}|${aliasAttr}]]`;
      }
      if (label && label !== target) {
        return `[[${target}|${label}]]`;
      }
      return `[[${target}]]`;
    },
  });

  // GitHub-style Callout blockquote -> `> [!TIP]\n> ...`
  td.addRule("tiptapCalloutBlockquote", {
    filter: (node) =>
      node.nodeName === "BLOCKQUOTE" &&
      Boolean((node as HTMLElement).getAttribute("data-callout")),
    replacement: (content, node) => {
      const kind = ((node as HTMLElement).getAttribute("data-callout") || "note").toUpperCase();
      const bodyLines = content
        .trim()
        .split(/\r?\n/)
        .map((l) => (l.trim() ? `> ${l}` : ">"))
        .join("\n");
      return `\n\n> [!${kind}]\n${bodyLines}\n\n`;
    },
  });

  // TipTap TaskList / TaskItem -> standard GFM `- [x] ` / `- [ ] `
  td.addRule("tiptapTaskItem", {
    filter: (node) =>
      node.nodeName === "LI" &&
      (node as HTMLElement).getAttribute("data-type") === "taskItem",
    replacement: (content, node) => {
      const checked =
        (node as HTMLElement).getAttribute("data-checked") === "true";
      const clean = content
        .replace(/^\n+/, "")
        .replace(/\n+$/, "")
        .replace(/\n/gm, "\n  ");
      return `- [${checked ? "x" : " "}] ${clean}\n`;
    },
  });

  // Clean fenced code blocks preserving exact language & safely escaping inner backticks
  td.addRule("tiptapFencedCodeBlock", {
    filter: (node) =>
      node.nodeName === "PRE" &&
      node.firstChild !== null &&
      node.firstChild.nodeName === "CODE",
    replacement: (_content, node) => {
      const codeNode = node.firstChild as HTMLElement;
      const className = codeNode.getAttribute("class") || "";
      const langMatch = className.match(/language-([^\s]+)/);
      const lang =
        (node as HTMLElement).getAttribute("data-language") ||
        (langMatch ? langMatch[1] : "");
      const code = (codeNode.textContent ?? "").replace(/\n$/, "");

      let fence = "```";
      while (code.includes(fence)) {
        fence += "`";
      }
      return `\n\n${fence}${lang}\n${code}\n${fence}\n\n`;
    },
  });

  // Ensure table cells with TipTap `<p>` wrappers serialize cleanly on one line
  td.addRule("tiptapTableCellParagraph", {
    filter: (node) =>
      node.nodeName === "P" &&
      node.parentNode !== null &&
      (node.parentNode.nodeName === "TD" || node.parentNode.nodeName === "TH"),
    replacement: (content) => content,
  });

  return td;
}

const turndown = createTurndown();

/**
 * Convert TipTap HTML back into clean, standard CommonMark + GFM Markdown.
 */
export function htmlToMarkdown(html: string): string {
  const md = turndown.turndown(html);
  return md.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/**
 * Convert raw inline Markdown in a heading line into clean, human-readable Outline text
 * (stripping `[#](#...)` anchor links, regular link URLs, emphasis markers, and HTML tags).
 */
function cleanHeadingText(raw: string): string {
  let out = raw.trim();
  // 1. Strip VuePress/VitePress/Docusaurus anchor links like `[#](#...)`, `[¶](#...)`, `[](#...)`
  out = out.replace(/\[\\?[#¶§🔗]*\]\([^)]*\)/g, "");
  // 2. Replace inline images `![alt](url)` with `alt`
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  // 3. Replace Markdown links `[label](url)` with `label`
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // 4. Replace WikiLinks `[[target|alias]]` -> `alias`, `[[target]]` -> `target`
  out = out.replace(/\[\[([^[\]|]+)\|([^[\]]+)\]\]/g, "$2");
  out = out.replace(/\[\[([^[\]]+)\]\]/g, "$1");
  // 5. Strip inline HTML tags (e.g. `<a class="header-anchor">#</a>`)
  out = out.replace(/<[^>]+>/g, "");
  // 6. Strip inline code backticks & emphasis/strikethrough delimiters
  out = out.replace(/`+([^`]*)`+/g, "$1");
  out = out.replace(/(\*\*|__|\*|_|~~)(.*?)\1/g, "$2");
  // 7. Remove leftover escaped/leading `#` anchor glyph + normalize spaces
  out = out.replace(/^\\?#+\s+/, "").replace(/\s+/g, " ").trim();
  return out || raw.trim();
}

/**
 * Extract Markdown headings for the Outline sidebar while safely ignoring fenced code blocks
 * (so Python/Bash `# comments` inside code blocks never appear in the outline).
 */
export function extractOutline(markdown: string): OutlineHeading[] {
  const headings: OutlineHeading[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  const lines = markdown.split(/\r?\n/);
  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (match) {
      headings.push({
        level: match[1].length,
        text: cleanHeadingText(match[2]),
        index: headings.length,
      });
    }
  }

  return headings;
}

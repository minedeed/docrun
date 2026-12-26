import type { JSONContent } from "@tiptap/react";

/**
 * Pure, DOM-free serializer that converts a TipTap / ProseMirror JSON AST (`editor.getJSON()`)
 * into clean, standard CommonMark + GFM Markdown (plus Frontmatter, KaTeX, WikiLinks, Callouts).
 *
 * Because it has zero DOM / `DOMParser` dependency, it runs inside a Web Worker sub-thread
 * so serializing 100KB+ documents NEVER blocks the UI main thread.
 */

function parseWikilinkHrefPure(
  href: string
): { target: string; alias?: string } | null {
  if (!href.startsWith("wikilink://")) return null;
  const rest = href.slice("wikilink://".length);
  const [rawTarget, query] = rest.split("?");
  if (!rawTarget) return null;
  let target = rawTarget;
  try {
    target = decodeURIComponent(rawTarget);
  } catch {
    // keep raw if malformed
  }
  const alias = query
    ? new URLSearchParams(query).get("alias") ?? undefined
    : undefined;
  return { target, alias };
}

function safeDecodeRelativePath(rawSrc: string): string {
  if (!rawSrc) return "";
  if (/^https?:\/\//i.test(rawSrc) || rawSrc.startsWith("data:")) {
    return rawSrc;
  }
  try {
    return decodeURIComponent(rawSrc);
  } catch {
    return rawSrc;
  }
}

function escapeTableCell(text: string): string {
  return text
    .replace(/\r?\n/g, "<br>")
    .replace(/\|/g, "\\|")
    .trim();
}

function wrapInlineCode(text: string): string {
  let fence = "`";
  while (text.includes(fence)) {
    fence += "`";
  }
  const needsPadding =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0);
  return needsPadding ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function wrapDelimited(text: string, delimiter: string): string {
  if (!text) return "";
  // Keep leading/trailing whitespace outside emphasis markers so GFM parses cleanly
  const match = text.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!match || !match[2]) return text;
  return `${match[1]}${delimiter}${match[2]}${delimiter}${match[3]}`;
}

function serializeTextNode(node: JSONContent): string {
  const raw = node.text ?? "";
  const marks = node.marks ?? [];
  if (marks.length === 0) return raw;

  // Apply code mark innermost, then emphasis/strike, then link outermost
  const codeMark = marks.find((m) => m.type === "code");
  const linkMark = marks.find((m) => m.type === "link");
  const otherMarks = marks.filter(
    (m) => m.type !== "code" && m.type !== "link"
  );

  let out = codeMark ? wrapInlineCode(raw) : raw;

  for (const mark of otherMarks) {
    if (mark.type === "bold" || mark.type === "strong") {
      out = wrapDelimited(out, "**");
    } else if (mark.type === "italic" || mark.type === "em") {
      out = wrapDelimited(out, "*");
    } else if (mark.type === "strike") {
      out = wrapDelimited(out, "~~");
    } else if (mark.type === "highlight") {
      out = wrapDelimited(out, "==");
    }
  }

  if (linkMark) {
    const href = String(linkMark.attrs?.href ?? "");
    const wiki = parseWikilinkHrefPure(href);
    if (wiki) {
      const label = raw.trim();
      if (wiki.alias && wiki.alias !== wiki.target) {
        return `[[${wiki.target}|${wiki.alias}]]`;
      }
      if (label && label !== wiki.target) {
        return `[[${wiki.target}|${label}]]`;
      }
      return `[[${wiki.target}]]`;
    }
    const title = linkMark.attrs?.title
      ? ` "${String(linkMark.attrs.title).replace(/"/g, '\\"')}"`
      : "";
    if (href) {
      out = `[${out}](${href}${title})`;
    }
  }

  return out;
}

function serializeInline(nodes?: JSONContent[]): string {
  if (!nodes || nodes.length === 0) return "";
  let out = "";
  for (const child of nodes) {
    switch (child.type) {
      case "text":
        out += serializeTextNode(child);
        break;
      case "hardBreak":
        out += "  \n";
        break;
      case "mathInline": {
        const latex = String(child.attrs?.latex ?? "").trim();
        out += `$${latex}$`;
        break;
      }
      case "footnoteRef": {
        const fnId = String(child.attrs?.id ?? "1").trim() || "1";
        out += `[^${fnId}]`;
        break;
      }
      case "image": {
        const alt = String(child.attrs?.alt ?? "");
        const src = safeDecodeRelativePath(String(child.attrs?.src ?? ""));
        if (src) {
          const title = child.attrs?.title
            ? ` "${String(child.attrs.title)}"`
            : "";
          out += `![${alt}](${src}${title})`;
        }
        break;
      }
      case "vaultAttachment": {
        const href = safeDecodeRelativePath(String(child.attrs?.href ?? ""));
        const rawName = String(child.attrs?.name ?? "")
          .replace(/^\s*(?:📎|📄|📁)\s*/u, "")
          .trim();
        const label = rawName || href.split("/").pop() || "附件";
        if (href) {
          out += `[📎 ${label}](${href})`;
        }
        break;
      }
      default:
        if (child.content) {
          out += serializeInline(child.content);
        }
        break;
    }
  }
  return out;
}

function extractPlainText(nodes?: JSONContent[]): string {
  if (!nodes || nodes.length === 0) return "";
  let out = "";
  for (const child of nodes) {
    if (child.type === "text") {
      out += child.text ?? "";
    } else if (child.type === "hardBreak") {
      out += "\n";
    } else if (child.content) {
      out += extractPlainText(child.content);
    }
  }
  return out;
}

function serializeListItem(
  item: JSONContent,
  marker: string,
  depth: number
): string {
  const indent = "  ".repeat(depth);
  const childIndent = "  ".repeat(depth + 1);
  const blocks = item.content ?? [];
  if (blocks.length === 0) {
    return `${indent}${marker}`;
  }

  const lines: string[] = [];
  blocks.forEach((child, idx) => {
    if (
      child.type === "bulletList" ||
      child.type === "orderedList" ||
      child.type === "taskList"
    ) {
      const nested = serializeBlock(child, depth + 1);
      if (idx === 0) {
        lines.push(`${indent}${marker}`);
      }
      if (nested) lines.push(nested);
      return;
    }

    const rendered = serializeBlock(child, depth + 1);
    if (idx === 0) {
      const parts = rendered.split("\n");
      lines.push(`${indent}${marker}${parts[0] ?? ""}`);
      for (let i = 1; i < parts.length; i++) {
        lines.push(parts[i] ? `${childIndent}${parts[i]}` : "");
      }
    } else {
      const parts = rendered.split("\n");
      for (const line of parts) {
        lines.push(line ? `${childIndent}${line}` : "");
      }
    }
  });

  return lines.join("\n");
}

function serializeTable(node: JSONContent): string {
  const rows = (node.content ?? []).filter((r) => r.type === "tableRow");
  if (rows.length === 0) return "";

  const matrix: string[][] = rows.map((row) =>
    (row.content ?? []).map((cell) => {
      const cellBlocks = (cell.content ?? [])
        .map((b) => serializeBlock(b, 0))
        .filter(Boolean)
        .join("<br>");
      return escapeTableCell(cellBlocks);
    })
  );

  const colCount = Math.max(1, ...matrix.map((r) => r.length));
  const padRow = (cells: string[]) => {
    const padded = [...cells];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };

  const header = padRow(matrix[0] ?? []);
  const divider = `| ${Array(colCount).fill("---").join(" | ")} |`;
  const body = matrix.slice(1).map(padRow);
  return [header, divider, ...body].join("\n");
}

function serializeBlock(node: JSONContent, listDepth: number): string {
  switch (node.type) {
    case "frontmatter": {
      const yaml = String(node.attrs?.yaml ?? "").trim();
      return `---\n${yaml}\n---`;
    }
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 1)));
      return `${"#".repeat(level)} ${serializeInline(node.content)}`;
    }
    case "paragraph":
      return serializeInline(node.content);
    case "codeBlock": {
      const lang = String(node.attrs?.language ?? "").trim();
      const code = extractPlainText(node.content).replace(/\n$/, "");
      let fence = "```";
      while (code.includes(fence)) {
        fence += "`";
      }
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case "mathBlock": {
      const latex = String(node.attrs?.latex ?? "").trim();
      return `$$\n${latex}\n$$`;
    }
    case "detailsBlock": {
      const summary = String(node.attrs?.summary ?? "展开详情").trim() || "展开详情";
      const body = String(node.attrs?.body ?? "").trim();
      return body
        ? `<details>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`
        : `<details>\n<summary>${summary}</summary>\n</details>`;
    }
    case "tocBlock":
      return "[TOC]";
    case "horizontalRule":
      return "---";
    case "blockquote": {
      const callout = node.attrs?.callout
        ? String(node.attrs.callout).toUpperCase()
        : null;
      const inner = (node.content ?? [])
        .map((c) => serializeBlock(c, 0))
        .filter((s) => s.length > 0)
        .join("\n\n");
      const quotedLines = inner
        .split("\n")
        .map((line) => (line.trim() ? `> ${line}` : ">"))
        .join("\n");
      if (callout) {
        return quotedLines
          ? `> [!${callout}]\n${quotedLines}`
          : `> [!${callout}]`;
      }
      return quotedLines;
    }
    case "bulletList":
      return (node.content ?? [])
        .map((item) => serializeListItem(item, "- ", listDepth))
        .join("\n");
    case "orderedList": {
      const start = Number(node.attrs?.start ?? 1);
      return (node.content ?? [])
        .map((item, i) => serializeListItem(item, `${start + i}. `, listDepth))
        .join("\n");
    }
    case "taskList":
      return (node.content ?? [])
        .map((item) => {
          const checked = Boolean(item.attrs?.checked);
          return serializeListItem(
            item,
            checked ? "- [x] " : "- [ ] ",
            listDepth
          );
        })
        .join("\n");
    case "table":
      return serializeTable(node);
    case "image": {
      const alt = String(node.attrs?.alt ?? "");
      const src = safeDecodeRelativePath(String(node.attrs?.src ?? ""));
      if (!src) return "";
      const title = node.attrs?.title
        ? ` "${String(node.attrs.title)}"`
        : "";
      return `![${alt}](${src}${title})`;
    }
    default: {
      if (node.content && node.content.length > 0) {
        return node.content
          .map((c) => serializeBlock(c, listDepth))
          .filter((s) => s.length > 0)
          .join("\n\n");
      }
      return "";
    }
  }
}

export function tiptapJsonToMarkdown(doc: JSONContent): string {
  const blocks = (doc.content ?? [])
    .map((node) => serializeBlock(node, 0))
    .filter((s) => s.length > 0);
  const joined = blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trimEnd();
  return joined ? `${joined}\n` : "";
}

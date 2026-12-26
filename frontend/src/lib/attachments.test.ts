import { describe, expect, it } from "vitest";
import {
  LARGE_ATTACHMENT_WARN_BYTES,
  buildAttachmentMarkdown,
  formatAttachmentLinkText,
  formatAttachmentSize,
  getAttachmentBadgeLabel,
  getAttachmentCategory,
  isImageFileName,
  isVaultAttachmentHref,
  normalizeVaultAttachmentRelPath,
  stripAttachmentPrefix,
} from "./attachments";

describe("attachments helpers", () => {
  it("recognizes vault attachment hrefs while rejecting external, anchor, and wikilink URLs", () => {
    expect(isVaultAttachmentHref("assets/方案说明-a1b2c3d4.pdf")).toBe(true);
    expect(isVaultAttachmentHref("./assets/report.docx")).toBe(true);
    expect(isVaultAttachmentHref("../assets/archive%202026.zip")).toBe(true);

    expect(isVaultAttachmentHref("https://example.com/assets/file.pdf")).toBe(false);
    expect(isVaultAttachmentHref("http://localhost/assets/a.pdf")).toBe(false);
    expect(isVaultAttachmentHref("wikilink://Note")).toBe(false);
    expect(isVaultAttachmentHref("docrun-reader://article/1")).toBe(false);
    expect(isVaultAttachmentHref("#section-1")).toBe(false);
    expect(isVaultAttachmentHref("notes/other.md")).toBe(false);
  });

  it("normalizes relative attachment paths cleanly from nested notes", () => {
    expect(
      normalizeVaultAttachmentRelPath("folder/sub/note.md", "../../assets/plan.pdf")
    ).toBe("assets/plan.pdf");
    expect(
      normalizeVaultAttachmentRelPath("note.md", "./assets/%E6%96%87%E6%A1%A3.pdf")
    ).toBe("assets/文档.pdf");
  });

  it("formats standard Markdown links and classifies file types", () => {
    expect(stripAttachmentPrefix("📎 季度报告.pdf")).toBe("季度报告.pdf");
    expect(formatAttachmentLinkText("季度报告.pdf")).toBe("📎 季度报告.pdf");
    expect(formatAttachmentLinkText("📎 季度报告.pdf")).toBe("📎 季度报告.pdf");
    expect(buildAttachmentMarkdown("季度报告.pdf", "assets/季度报告-12345678.pdf")).toBe(
      "[📎 季度报告.pdf](assets/季度报告-12345678.pdf)"
    );

    expect(getAttachmentCategory("assets/a.pdf")).toBe("pdf");
    expect(getAttachmentCategory("assets/a.docx")).toBe("doc");
    expect(getAttachmentCategory("assets/a.xlsx")).toBe("sheet");
    expect(getAttachmentCategory("assets/a.pptx")).toBe("slide");
    expect(getAttachmentCategory("assets/a.zip")).toBe("archive");
    expect(getAttachmentCategory("assets/a.mp3")).toBe("audio");
    expect(getAttachmentCategory("assets/a.mp4")).toBe("video");
    expect(getAttachmentCategory("assets/a.epub")).toBe("ebook");
    expect(getAttachmentCategory("assets/a.ts")).toBe("code");
    expect(getAttachmentCategory("assets/a.bin")).toBe("file");

    expect(getAttachmentBadgeLabel("assets/report.pdf")).toBe("PDF");
    expect(getAttachmentBadgeLabel("assets/readme")).toBe("FILE");
    expect(isImageFileName("assets/photo.JPG")).toBe(true);
    expect(isImageFileName("assets/report.pdf")).toBe(false);
  });

  it("formats byte sizes and enforces 20MB warning threshold", () => {
    expect(LARGE_ATTACHMENT_WARN_BYTES).toBe(20 * 1024 * 1024);
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(312 * 1024)).toBe("312.0 KB");
    expect(formatAttachmentSize(4.5 * 1024 * 1024)).toBe("4.50 MB");
  });
});

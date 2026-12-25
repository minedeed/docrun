import { describe, expect, it } from "vitest";
import {
  buildCardFromHighlight,
  createNewSrsCard,
  exportDeckToAnkiTsv,
  mergeImportedCards,
  parseMarkdownQaCards,
  parseVocabularyMarkdown,
  previewRatingIntervals,
  scheduleFsrsCard,
} from "./fsrs";

describe("FSRS Spaced Repetition Engine & Card Importers", () => {
  it("schedules new and review cards monotonically across Again/Hard/Good/Easy", () => {
    const now = 1_700_000_000;
    const card = createNewSrsCard({
      id: "c1",
      deck: "custom",
      front: "What is ownership in Rust?",
      back: "Each value has a single owner; dropped when owner leaves scope.",
      nowUnix: now,
    });

    const again = scheduleFsrsCard(card, 1, now);
    const hard = scheduleFsrsCard(card, 2, now);
    const good = scheduleFsrsCard(card, 3, now);
    const easy = scheduleFsrsCard(card, 4, now);

    expect(again.intervalSecs).toBeLessThan(hard.intervalSecs);
    expect(hard.intervalSecs).toBeLessThan(good.intervalSecs);
    expect(good.intervalSecs).toBeLessThan(easy.intervalSecs);
    expect(again.card.lapses).toBe(1);
    expect(good.card.reps).toBe(1);

    // Subsequent Good review increases interval further
    const second = scheduleFsrsCard(
      good.card,
      3,
      good.card.dueUnix
    );
    expect(second.intervalSecs).toBeGreaterThan(good.intervalSecs);
    expect(second.card.reps).toBe(2);

    const previews = previewRatingIntervals(good.card, good.card.dueUnix);
    expect(previews[1]).toContain("分钟");
    expect(previews[3]).toContain("天");
  });

  it("parses Vocabulary.md bullets and tables into deduplicated vocab cards", () => {
    const md = [
      "# 生词本",
      "- **ephemeral** `/ɪˈfem.ər.əl/` — 短暂的，转瞬即逝的",
      "- **idempotent**: 幂等的",
      "| 单词 | 音标 | 释义 |",
      "| --- | --- | --- |",
      "| **resilient** | `/rɪˈzɪl.jənt/` | 有弹性的，可恢复的 |",
      "| ephemeral | `/ɪˈfem.ər.əl/` | duplicate ignored |",
    ].join("\n");

    const cards = parseVocabularyMarkdown(md, 1000);
    expect(cards).toHaveLength(3);
    expect(cards[0].front).toContain("ephemeral");
    expect(cards[0].back).toContain("短暂的");
    expect(cards[2].front).toContain("resilient");
  });

  it("parses Markdown Q/A blocks and inline :: flashcards while ignoring code fences", () => {
    const md = [
      "# Rust Notes",
      "Q: What does `?` operator do?",
      "A: Propagates Err/None early to caller.",
      "- RAII :: Resource Acquisition Is Initialization",
      "```rust",
      "// std::vec::Vec :: not a card",
      "```",
    ].join("\n");

    const cards = parseMarkdownQaCards(md, "rust.md", 1000);
    expect(cards).toHaveLength(2);
    expect(cards[0].front).toBe("What does `?` operator do?");
    expect(cards[1].front).toBe("RAII");
    expect(cards[1].back).toBe("Resource Acquisition Is Initialization");
  });

  it("merges imported cards without resetting review progress and exports valid Anki TSV", () => {
    const now = 1_700_000_000;
    const hlCard = buildCardFromHighlight(
      {
        id: "h1",
        source_kind: "ebook",
        source_id: "b1",
        source_title: "DDIA",
        quote: "Replication means keeping a copy of the same data on multiple machines.",
        note: "什么是复制 (Replication)？",
        color: "amber",
        created_at_unix: now,
      },
      now
    );
    const reviewed = scheduleFsrsCard(hlCard, 3, now).card;
    const merged = mergeImportedCards([reviewed], [hlCard]);
    expect(merged.added).toBe(0);
    expect(merged.cards[0].reps).toBe(1);

    const tsv = exportDeckToAnkiTsv(merged.cards);
    expect(tsv).toContain("#separator:tab");
    expect(tsv).toContain("什么是复制 (Replication)？");
    expect(tsv).toContain("highlight ebook");
  });
});

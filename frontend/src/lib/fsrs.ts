import type { UnifiedHighlightItem } from "./ipc";

export type FsrsRating = 1 | 2 | 3 | 4; // 1=Again, 2=Hard, 3=Good, 4=Easy
export type CardDeckKind = "vocab" | "highlight" | "note" | "custom";
export type CardState = "new" | "learning" | "review" | "relearning";

export interface SrsCard {
  id: string;
  deck: CardDeckKind;
  front: string;
  back: string;
  sourceLabel?: string;
  sourcePath?: string;
  tags: string[];
  /** FSRS scheduling fields */
  state: CardState;
  stability: number; // days
  difficulty: number; // [1..10]
  reps: number;
  lapses: number;
  dueUnix: number;
  lastReviewUnix: number;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface SrsDeckState {
  version: 1;
  cards: SrsCard[];
  /** Map of YYYY-MM-DD -> number of cards reviewed that day */
  dailyReviews: Record<string, number>;
}

// Default FSRS-4.5/5 core weights (open-source defaults tuned on Anki revlogs)
const W = [
  0.40255, 1.18385, 3.173, 15.69105, // w0..w3: initial stability for Again/Hard/Good/Easy
  7.1949, 0.5345, 1.4604, 0.0046,    // w4..w7: difficulty params
  1.54575, 0.1192, 1.01925,          // w8..w10: recall stability growth
  1.9395, 0.11, 0.29605, 2.2698,     // w11..w14: forget stability
  0.2315, 2.9898,                    // w15..w16: hard penalty & easy bonus
];

const REQUEST_RETENTION = 0.9;
const FACTOR = 19 / 81;
const DECAY = -0.5;
const SECS_PER_DAY = 86_400;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function initDifficulty(rating: FsrsRating): number {
  return clamp(W[4] - Math.exp(W[5] * (rating - 1)) + 1, 1, 10);
}

function nextDifficulty(d: number, rating: FsrsRating): number {
  const delta = -W[6] * (rating - 3);
  const damped = d + (delta * (10 - d)) / 9;
  const meanReverted = W[7] * initDifficulty(4) + (1 - W[7]) * damped;
  return clamp(meanReverted, 1, 10);
}

function retrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0) return 0;
  return Math.pow(1 + (FACTOR * Math.max(0, elapsedDays)) / stability, DECAY);
}

function nextRecallStability(
  d: number,
  s: number,
  r: number,
  rating: FsrsRating
): number {
  const hardPenalty = rating === 2 ? W[15] : 1;
  const easyBonus = rating === 4 ? W[16] : 1;
  const factor =
    Math.exp(W[8]) *
    (11 - d) *
    Math.pow(Math.max(0.1, s), -W[9]) *
    (Math.exp((1 - r) * W[10]) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, s * (1 + factor));
}

function nextForgetStability(d: number, s: number, r: number): number {
  const sPost =
    W[11] *
    Math.pow(d, -W[12]) *
    (Math.pow(Math.max(0.1, s) + 1, W[13]) - 1) *
    Math.exp((1 - r) * W[14]);
  return Math.max(0.1, Math.min(s, sPost));
}

function stabilityToIntervalDays(stability: number): number {
  const raw =
    (stability / FACTOR) * (Math.pow(REQUEST_RETENTION, 1 / DECAY) - 1);
  return Math.max(1, Math.round(raw));
}

export function formatIntervalSeconds(secs: number): string {
  if (secs < 3600) {
    return `${Math.max(1, Math.round(secs / 60))} 分钟`;
  }
  const days = secs / SECS_PER_DAY;
  if (days < 1) {
    return `${Math.max(1, Math.round(secs / 3600))} 小时`;
  }
  if (days < 14) {
    return `${Math.round(days)} 天`;
  }
  if (days < 60) {
    return `${(days / 7).toFixed(1)} 周`;
  }
  if (days < 365) {
    return `${(days / 30).toFixed(1)} 个月`;
  }
  return `${(days / 365).toFixed(1)} 年`;
}

/**
 * Compute the next FSRS scheduling state for a card given a 1-4 rating.
 */
export function scheduleFsrsCard(
  card: SrsCard,
  rating: FsrsRating,
  nowUnix = Math.floor(Date.now() / 1000)
): { card: SrsCard; intervalSecs: number } {
  const isFirstReview = card.state === "new" || card.reps === 0;
  let stability: number;
  let difficulty: number;
  let nextState: CardState;
  let lapses = card.lapses;
  let intervalSecs: number;

  if (isFirstReview) {
    stability = W[rating - 1];
    difficulty = initDifficulty(rating);
    if (rating === 1) {
      nextState = "learning";
      intervalSecs = 10 * 60; // 10 minutes
      lapses += 1;
    } else if (rating === 2) {
      nextState = "learning";
      intervalSecs = 12 * 3600; // 12 hours
    } else if (rating === 3) {
      nextState = "review";
      intervalSecs = stabilityToIntervalDays(stability) * SECS_PER_DAY;
    } else {
      nextState = "review";
      intervalSecs = Math.max(4, stabilityToIntervalDays(stability)) * SECS_PER_DAY;
    }
  } else {
    const elapsedDays = Math.max(
      0,
      (nowUnix - (card.lastReviewUnix || nowUnix)) / SECS_PER_DAY
    );
    const r = retrievability(elapsedDays, Math.max(0.1, card.stability));
    difficulty = nextDifficulty(card.difficulty || 5, rating);

    if (rating === 1) {
      stability = nextForgetStability(difficulty, Math.max(0.1, card.stability), r);
      nextState = "relearning";
      lapses += 1;
      intervalSecs = 10 * 60; // 10 minutes retry
    } else {
      stability = nextRecallStability(
        difficulty,
        Math.max(0.1, card.stability),
        r,
        rating
      );
      nextState = "review";
      let days = stabilityToIntervalDays(stability);
      if (rating === 2) days = Math.max(1, Math.round(days * 0.8));
      if (rating === 4) days = Math.max(days + 1, Math.round(days * 1.25));
      intervalSecs = days * SECS_PER_DAY;
    }
  }

  const updated: SrsCard = {
    ...card,
    state: nextState,
    stability: Number(stability.toFixed(4)),
    difficulty: Number(difficulty.toFixed(4)),
    reps: card.reps + 1,
    lapses,
    dueUnix: nowUnix + intervalSecs,
    lastReviewUnix: nowUnix,
    updatedAt: nowUnix,
  };
  return { card: updated, intervalSecs };
}

export function previewRatingIntervals(
  card: SrsCard,
  nowUnix = Math.floor(Date.now() / 1000)
): Record<FsrsRating, string> {
  return {
    1: formatIntervalSeconds(scheduleFsrsCard(card, 1, nowUnix).intervalSecs),
    2: formatIntervalSeconds(scheduleFsrsCard(card, 2, nowUnix).intervalSecs),
    3: formatIntervalSeconds(scheduleFsrsCard(card, 3, nowUnix).intervalSecs),
    4: formatIntervalSeconds(scheduleFsrsCard(card, 4, nowUnix).intervalSecs),
  };
}

export function createNewSrsCard(params: {
  id: string;
  deck: CardDeckKind;
  front: string;
  back: string;
  sourceLabel?: string;
  sourcePath?: string;
  tags?: string[];
  nowUnix?: number;
}): SrsCard {
  const now = params.nowUnix ?? Math.floor(Date.now() / 1000);
  return {
    id: params.id,
    deck: params.deck,
    front: params.front.trim(),
    back: params.back.trim(),
    sourceLabel: params.sourceLabel,
    sourcePath: params.sourcePath,
    tags: params.tags ?? [],
    state: "new",
    stability: 0,
    difficulty: 5,
    reps: 0,
    lapses: 0,
    dueUnix: now,
    lastReviewUnix: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function stableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** Build a deterministic SRS card from a Reader highlight/annotation. */
export function buildCardFromHighlight(
  h: UnifiedHighlightItem,
  nowUnix = Math.floor(Date.now() / 1000)
): SrsCard {
  const hasNote = Boolean(h.note?.trim());
  const front = hasNote
    ? `${h.note!.trim()}\n\n——《${h.source_title}》${h.chapter_title ? ` · ${h.chapter_title}` : ""}`
    : `回顾以下摘录的核心观点：\n\n「${h.quote.slice(0, 160)}${h.quote.length > 160 ? "…" : ""}」`;
  const back = hasNote
    ? `原文摘录：\n${h.quote}`
    : `来源：《${h.source_title}》${h.chapter_title ? ` · ${h.chapter_title}` : ""}${h.source_author ? `（${h.source_author}）` : ""}`;

  return createNewSrsCard({
    id: `hl:${h.source_kind}:${h.source_id}:${h.id}`,
    deck: "highlight",
    front,
    back,
    sourceLabel: h.source_title,
    tags: ["highlight", h.source_kind],
    nowUnix,
  });
}

/**
 * Parse DocRun `Vocabulary.md` entries into vocabulary flashcards.
 * Supports:
 * - `- **word** `/phonetic/` — translation` (or `:` / `-`)
 * - `| word | phonetic | translation |` markdown table rows
 */
export function parseVocabularyMarkdown(
  markdown: string,
  nowUnix = Math.floor(Date.now() / 1000)
): SrsCard[] {
  const cards: SrsCard[] = [];
  const seen = new Set<string>();

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    // Pattern 1: `- **word** ... — meaning` or `- **word**: meaning`
    const bulletMatch = line.match(
      /^[-*]\s+\*\*([^*]+)\*\*\s*(?:`([^`]+)`\s*)?(?:[—–\-:：]\s*)(.+)$/
    );
    if (bulletMatch) {
      const word = bulletMatch[1].trim();
      const phonetic = bulletMatch[2]?.trim();
      const meaning = bulletMatch[3].trim();
      const key = word.toLowerCase();
      if (word && meaning && !seen.has(key)) {
        seen.add(key);
        cards.push(
          createNewSrsCard({
            id: `vocab:${stableHash(key)}`,
            deck: "vocab",
            front: phonetic ? `${word}\n${phonetic}` : word,
            back: meaning,
            sourceLabel: "Vocabulary.md",
            sourcePath: "Vocabulary.md",
            tags: ["vocabulary"],
            nowUnix,
          })
        );
      }
      continue;
    }

    // Pattern 2: Markdown table row `| word | phonetic | meaning |` or `| word | meaning |`
    if (line.startsWith("|") && line.endsWith("|")) {
      const cols = line
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      if (
        cols.length >= 2 &&
        !/^[-:]+$/.test(cols[0]) &&
        !/^(?:词条|单词|word|term)$/i.test(cols[0])
      ) {
        const word = cols[0].replace(/\*\*/g, "").trim();
        const phonetic = cols.length >= 3 ? cols[1].replace(/`/g, "").trim() : "";
        const meaning = (cols.length >= 3 ? cols[2] : cols[1]).trim();
        const key = word.toLowerCase();
        if (word && meaning && !seen.has(key)) {
          seen.add(key);
          cards.push(
            createNewSrsCard({
              id: `vocab:${stableHash(key)}`,
              deck: "vocab",
              front: phonetic ? `${word}\n${phonetic}` : word,
              back: meaning,
              sourceLabel: "Vocabulary.md",
              sourcePath: "Vocabulary.md",
              tags: ["vocabulary"],
              nowUnix,
            })
          );
        }
      }
    }
  }
  return cards;
}

/**
 * Parse Q&A flashcards from any Markdown note:
 * - Single-line `Question :: Answer`
 * - Multi-line `Q: ...` followed by `A: ...`
 */
export function parseMarkdownQaCards(
  markdown: string,
  sourcePath: string,
  nowUnix = Math.floor(Date.now() / 1000)
): SrsCard[] {
  const stripped = markdown.replace(/```[\s\S]*?```/g, "");
  const cards: SrsCard[] = [];
  const lines = stripped.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    // `Q: ...` followed by `A: ...`
    const qMatch = line.match(/^(?:Q|问)[:：]\s*(.+)$/i);
    if (qMatch && i + 1 < lines.length) {
      const aMatch = lines[i + 1].trim().match(/^(?:A|答)[:：]\s*(.+)$/i);
      if (aMatch) {
        const front = qMatch[1].trim();
        const back = aMatch[1].trim();
        cards.push(
          createNewSrsCard({
            id: `note:${stableHash(`${sourcePath}::${front}`)}`,
            deck: "note",
            front,
            back,
            sourceLabel: sourcePath.replace(/\.md$/i, ""),
            sourcePath,
            tags: ["note"],
            nowUnix,
          })
        );
        i += 1;
        continue;
      }
    }

    // Inline `Term :: Definition`
    const sepIdx = line.indexOf(" :: ");
    if (sepIdx > 0 && !line.startsWith("#")) {
      const front = line
        .slice(0, sepIdx)
        .replace(/^[-*]\s+/, "")
        .trim();
      const back = line.slice(sepIdx + 4).trim();
      if (front && back) {
        cards.push(
          createNewSrsCard({
            id: `note:${stableHash(`${sourcePath}::${front}`)}`,
            deck: "note",
            front,
            back,
            sourceLabel: sourcePath.replace(/\.md$/i, ""),
            sourcePath,
            tags: ["note"],
            nowUnix,
          })
        );
      }
    }
  }
  return cards;
}

/** Merge newly imported cards into an existing deck without resetting scheduling progress. */
export function mergeImportedCards(
  existing: SrsCard[],
  incoming: SrsCard[]
): { cards: SrsCard[]; added: number; updated: number } {
  const byId = new Map<string, SrsCard>();
  for (const c of existing) byId.set(c.id, c);

  let added = 0;
  let updated = 0;
  for (const c of incoming) {
    const prev = byId.get(c.id);
    if (!prev) {
      byId.set(c.id, c);
      added += 1;
    } else if (
      !prev.deleted &&
      (prev.front !== c.front || prev.back !== c.back)
    ) {
      byId.set(c.id, {
        ...prev,
        front: c.front,
        back: c.back,
        updatedAt: Math.max(prev.updatedAt, c.updatedAt),
      });
      updated += 1;
    }
  }
  return { cards: Array.from(byId.values()), added, updated };
}

/** Export active cards to Anki-compatible tab-separated values (`Front\tBack\tTags`). */
export function exportDeckToAnkiTsv(cards: SrsCard[]): string {
  const cleanField = (s: string) =>
    s
      .replace(/\t/g, "  ")
      .replace(/\r?\n/g, "<br>");
  const header = "#separator:tab\n#html:true\n#tags column:3\n";
  const rows = cards
    .filter((c) => !c.deleted)
    .map((c) => `${cleanField(c.front)}\t${cleanField(c.back)}\t${c.tags.join(" ")}`);
  return header + rows.join("\n") + (rows.length > 0 ? "\n" : "");
}

export function parseSrsDeckState(raw: string | null): SrsDeckState {
  if (!raw) return { version: 1, cards: [], dailyReviews: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<SrsDeckState>;
    return {
      version: 1,
      cards: Array.isArray(parsed.cards) ? parsed.cards : [],
      dailyReviews:
        parsed.dailyReviews && typeof parsed.dailyReviews === "object"
          ? parsed.dailyReviews
          : {},
    };
  } catch {
    return { version: 1, cards: [], dailyReviews: {} };
  }
}

/**
 * EmEditor-inspired Side-by-Side & Unified Diff and Hunk Merge Engine.
 */

export interface DiffRow {
  kind: "equal" | "add" | "del" | "replace";
  leftLineNo: number | null;
  rightLineNo: number | null;
  leftText: string;
  rightText: string;
  hunkId: number | null;
}

export interface DiffHunk {
  id: number;
  leftStart: number; // 0-based line index
  leftCount: number;
  rightStart: number;
  rightCount: number;
  leftLines: string[];
  rightLines: string[];
}

export interface DiffResult {
  rows: DiffRow[];
  hunks: DiffHunk[];
  addedCount: number;
  removedCount: number;
  changedCount: number;
}

export interface DiffOptions {
  ignoreWhitespace?: boolean;
  ignoreCase?: boolean;
}

function normalizeForCompare(line: string, opts: DiffOptions): string {
  let s = line;
  if (opts.ignoreWhitespace) {
    s = s.replace(/\s+/g, " ").trim();
  }
  if (opts.ignoreCase) {
    s = s.toLowerCase();
  }
  return s;
}

/**
 * Compute line-level diff using LCS (with fast common-prefix/suffix trimming so
 * large documents with localized edits diff in sub-millisecond time).
 */
export function computeSideBySideDiff(
  leftText: string,
  rightText: string,
  options: DiffOptions = {}
): DiffResult {
  const left = leftText.replace(/\r\n/g, "\n").split("\n");
  const right = rightText.replace(/\r\n/g, "\n").split("\n");

  const normL = left.map((l) => normalizeForCompare(l, options));
  const normR = right.map((r) => normalizeForCompare(r, options));

  let prefix = 0;
  while (prefix < normL.length && prefix < normR.length && normL[prefix] === normR[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < normL.length - prefix &&
    suffix < normR.length - prefix &&
    normL[normL.length - 1 - suffix] === normR[normR.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midL = normL.slice(prefix, normL.length - suffix);
  const midR = normR.slice(prefix, normR.length - suffix);

  type EditOp = { type: "eq" | "del" | "add"; li?: number; ri?: number };
  const ops: EditOp[] = [];

  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "eq", li: i, ri: i });
  }

  const m = midL.length;
  const n = midR.length;

  if (m * n <= 1_500_000) {
    // Exact LCS DP table
    const stride = n + 1;
    const dp = new Int32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midL[i] === midR[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const a = dp[(i + 1) * stride + j];
          const b = dp[i * stride + (j + 1)];
          dp[i * stride + j] = a >= b ? a : b;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midL[i] === midR[j]) {
        ops.push({ type: "eq", li: prefix + i, ri: prefix + j });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ type: "del", li: prefix + i });
        i++;
      } else {
        ops.push({ type: "add", ri: prefix + j });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: "del", li: prefix + i });
      i++;
    }
    while (j < n) {
      ops.push({ type: "add", ri: prefix + j });
      j++;
    }
  } else {
    // Fast linear fallback for extreme multi-thousand-line completely divergent diffs
    for (let i = 0; i < m; i++) ops.push({ type: "del", li: prefix + i });
    for (let j = 0; j < n; j++) ops.push({ type: "add", ri: prefix + j });
  }

  for (let k = 0; k < suffix; k++) {
    ops.push({
      type: "eq",
      li: left.length - suffix + k,
      ri: right.length - suffix + k,
    });
  }

  // Group contiguous del/add runs into hunks and pair them into side-by-side rows
  const rows: DiffRow[] = [];
  const hunks: DiffHunk[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let changedCount = 0;

  let idx = 0;
  while (idx < ops.length) {
    const op = ops[idx];
    if (op.type === "eq") {
      rows.push({
        kind: "equal",
        leftLineNo: (op.li ?? 0) + 1,
        rightLineNo: (op.ri ?? 0) + 1,
        leftText: left[op.li ?? 0],
        rightText: right[op.ri ?? 0],
        hunkId: null,
      });
      idx++;
      continue;
    }

    const delIndices: number[] = [];
    const addIndices: number[] = [];
    while (idx < ops.length && ops[idx].type !== "eq") {
      if (ops[idx].type === "del" && ops[idx].li !== undefined) {
        delIndices.push(ops[idx].li!);
      } else if (ops[idx].type === "add" && ops[idx].ri !== undefined) {
        addIndices.push(ops[idx].ri!);
      }
      idx++;
    }

    const hunkId = hunks.length;
    const leftStart =
      delIndices.length > 0
        ? delIndices[0]
        : rows.length > 0
          ? rows[rows.length - 1].leftLineNo ?? 0
          : 0;
    const rightStart =
      addIndices.length > 0
        ? addIndices[0]
        : rows.length > 0
          ? rows[rows.length - 1].rightLineNo ?? 0
          : 0;

    hunks.push({
      id: hunkId,
      leftStart,
      leftCount: delIndices.length,
      rightStart,
      rightCount: addIndices.length,
      leftLines: delIndices.map((li) => left[li]),
      rightLines: addIndices.map((ri) => right[ri]),
    });

    const pairLen = Math.max(delIndices.length, addIndices.length);
    for (let k = 0; k < pairLen; k++) {
      const li = delIndices[k];
      const ri = addIndices[k];
      if (li !== undefined && ri !== undefined) {
        changedCount++;
        rows.push({
          kind: "replace",
          leftLineNo: li + 1,
          rightLineNo: ri + 1,
          leftText: left[li],
          rightText: right[ri],
          hunkId,
        });
      } else if (li !== undefined) {
        removedCount++;
        rows.push({
          kind: "del",
          leftLineNo: li + 1,
          rightLineNo: null,
          leftText: left[li],
          rightText: "",
          hunkId,
        });
      } else if (ri !== undefined) {
        addedCount++;
        rows.push({
          kind: "add",
          leftLineNo: null,
          rightLineNo: ri + 1,
          leftText: "",
          rightText: right[ri],
          hunkId,
        });
      }
    }
  }

  return { rows, hunks, addedCount, removedCount, changedCount };
}

/**
 * Apply a single hunk from the right document into the left document (EmEditor Diff Merge).
 */
export function applyHunkFromRight(
  leftText: string,
  hunk: DiffHunk
): string {
  const lines = leftText.replace(/\r\n/g, "\n").split("\n");
  const updated = [
    ...lines.slice(0, hunk.leftStart),
    ...hunk.rightLines,
    ...lines.slice(hunk.leftStart + hunk.leftCount),
  ];
  return updated.join("\n");
}

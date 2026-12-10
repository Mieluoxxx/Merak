export type DiffOpKind = "equal" | "delete" | "insert";

export interface LineDiffOp {
  kind: DiffOpKind;
  line: string;
  beforeLine: number | null;
  afterLine: number | null;
}

export interface TextDiffHunk {
  beforeStart: number;
  beforeCount: number;
  afterStart: number;
  afterCount: number;
  ops: LineDiffOp[];
}

export interface TextDiffResult {
  ops: LineDiffOp[];
  hunks: TextDiffHunk[];
  unified: string;
  additions: number;
  deletions: number;
  coarse: boolean;
  identical: boolean;
}

export interface InlineDiffSpan {
  kind: DiffOpKind;
  text: string;
}

export type MarkdownBlockKind =
  | "heading"
  | "code"
  | "table"
  | "quote"
  | "listItem"
  | "divider"
  | "equation"
  | "image"
  | "directive"
  | "paragraph";

export interface MarkdownBlock {
  kind: MarkdownBlockKind;
  raw: string;
  /** Plain/stripped text for inline comparison & compact previews. */
  text: string;
  /** Heading level (1-6) when kind === "heading". */
  level?: number;
  /** Code fence language when kind === "code". */
  language?: string;
  /** Code body without fences when kind === "code". */
  codeBody?: string;
  /** List marker ("-", "*", "1.", "- [ ]", "- [x]") when kind === "listItem". */
  listMarker?: string;
  /** Indentation spaces for nested list items. */
  indent?: number;
  /** Parsed table rows when kind === "table". */
  tableRows?: string[][];
}

export type MarkdownBlockDiffItem =
  | {
      kind: "equal";
      block: MarkdownBlock;
    }
  | {
      kind: "inserted";
      block: MarkdownBlock;
    }
  | {
      kind: "deleted";
      blocks: MarkdownBlock[];
    }
  | {
      kind: "modified";
      before: MarkdownBlock;
      after: MarkdownBlock;
      inlineDiff: InlineDiffSpan[];
    };

export interface MarkdownBlockDiffResult {
  items: MarkdownBlockDiffItem[];
  changeIndices: number[];
  addedCount: number;
  deletedCount: number;
  modifiedCount: number;
  coarse: boolean;
  identical: boolean;
}

const DEFAULT_MAX_CELLS = 1 << 20; // 1,048,576 cells (LayerFS bounded LCS budget)
const DEFAULT_CONTEXT_LINES = 3;

/**
 * Finds unique anchors shared exactly once in `a[aStart..aEnd)` and `b[bStart..bEnd)`,
 * then selects the longest increasing subsequence (Patience sorting).
 */
function findPatienceAnchors(
  a: readonly string[],
  aStart: number,
  aEnd: number,
  b: readonly string[],
  bStart: number,
  bEnd: number,
): Array<[number, number]> {
  const aCounts = new Map<string, number>();
  const aIndex = new Map<string, number>();
  for (let i = aStart; i < aEnd; i++) {
    const key = a[i]!;
    const count = (aCounts.get(key) ?? 0) + 1;
    aCounts.set(key, count);
    if (count === 1) aIndex.set(key, i);
  }

  const bCounts = new Map<string, number>();
  const bIndex = new Map<string, number>();
  for (let j = bStart; j < bEnd; j++) {
    const key = b[j]!;
    if (aCounts.get(key) !== 1) continue;
    const count = (bCounts.get(key) ?? 0) + 1;
    bCounts.set(key, count);
    if (count === 1) bIndex.set(key, j);
  }

  const pairs: Array<[number, number]> = [];
  for (let i = aStart; i < aEnd; i++) {
    const key = a[i]!;
    if (aCounts.get(key) === 1 && bCounts.get(key) === 1) {
      pairs.push([i, bIndex.get(key)!]);
    }
  }
  if (pairs.length === 0) return [];

  // Longest Increasing Subsequence on b-index (O(k log k)).
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);

  for (let i = 0; i < pairs.length; i++) {
    const bVal = pairs[i]![1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pairs[tails[mid]!]![1] < bVal) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo > 0) {
      prev[i] = tails[lo - 1]!;
    }
    tails[lo] = i;
  }

  const result: Array<[number, number]> = [];
  let cursor = tails.length > 0 ? tails[tails.length - 1]! : -1;
  while (cursor !== -1) {
    result.push(pairs[cursor]!);
    cursor = prev[cursor]!;
  }
  result.reverse();
  return result;
}

interface RawSeqOp {
  kind: DiffOpKind;
  aIdx: number;
  bIdx: number;
}

function diffRange(
  a: readonly string[],
  aStart: number,
  aEnd: number,
  b: readonly string[],
  bStart: number,
  bEnd: number,
  maxCells: number,
  out: RawSeqOp[],
  state: { coarse: boolean },
  allowPatience = true,
): void {
  // Trim common prefix.
  let aLo = aStart;
  let bLo = bStart;
  while (aLo < aEnd && bLo < bEnd && a[aLo] === b[bLo]) {
    out.push({ kind: "equal", aIdx: aLo, bIdx: bLo });
    aLo++;
    bLo++;
  }

  // Trim common suffix.
  let aHi = aEnd;
  let bHi = bEnd;
  const suffix: RawSeqOp[] = [];
  while (aHi > aLo && bHi > bLo && a[aHi - 1] === b[bHi - 1]) {
    aHi--;
    bHi--;
    suffix.push({ kind: "equal", aIdx: aHi, bIdx: bHi });
  }

  const m = aHi - aLo;
  const n = bHi - bLo;

  if (m === 0) {
    for (let j = bLo; j < bHi; j++) {
      out.push({ kind: "insert", aIdx: -1, bIdx: j });
    }
  } else if (n === 0) {
    for (let i = aLo; i < aHi; i++) {
      out.push({ kind: "delete", aIdx: i, bIdx: -1 });
    }
  } else if (m * n <= maxCells) {
    // Exact LCS DP table (Uint32Array flat buffer for low GC overhead).
    const stride = n + 1;
    const dp = new Uint32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      const aVal = a[aLo + i]!;
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j--) {
        if (aVal === b[bLo + j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
        } else {
          const down = dp[nextRowOffset + j]!;
          const right = dp[rowOffset + j + 1]!;
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    // Backtrack preferring deletions before insertions for clean unified hunks.
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[aLo + i] === b[bLo + j]) {
        out.push({ kind: "equal", aIdx: aLo + i, bIdx: bLo + j });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
        out.push({ kind: "delete", aIdx: aLo + i, bIdx: -1 });
        i++;
      } else {
        out.push({ kind: "insert", aIdx: -1, bIdx: bLo + j });
        j++;
      }
    }
    while (i < m) {
      out.push({ kind: "delete", aIdx: aLo + i, bIdx: -1 });
      i++;
    }
    while (j < n) {
      out.push({ kind: "insert", aIdx: -1, bIdx: bLo + j });
      j++;
    }
  } else if (allowPatience) {
    const anchors = findPatienceAnchors(a, aLo, aHi, b, bLo, bHi);
    if (anchors.length > 0) {
      let curA = aLo;
      let curB = bLo;
      for (const [ancA, ancB] of anchors) {
        diffRange(a, curA, ancA, b, curB, ancB, maxCells, out, state, true);
        out.push({ kind: "equal", aIdx: ancA, bIdx: ancB });
        curA = ancA + 1;
        curB = ancB + 1;
      }
      diffRange(a, curA, aHi, b, curB, bHi, maxCells, out, state, true);
    } else {
      state.coarse = true;
      for (let i = aLo; i < aHi; i++) {
        out.push({ kind: "delete", aIdx: i, bIdx: -1 });
      }
      for (let j = bLo; j < bHi; j++) {
        out.push({ kind: "insert", aIdx: -1, bIdx: j });
      }
    }
  } else {
    state.coarse = true;
    for (let i = aLo; i < aHi; i++) {
      out.push({ kind: "delete", aIdx: i, bIdx: -1 });
    }
    for (let j = bLo; j < bHi; j++) {
      out.push({ kind: "insert", aIdx: -1, bIdx: j });
    }
  }

  for (let k = suffix.length - 1; k >= 0; k--) {
    out.push(suffix[k]!);
  }
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

function buildHunks(ops: readonly LineDiffOp[], contextLines: number): TextDiffHunk[] {
  const changeIndices: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]!.kind !== "equal") {
      changeIndices.push(i);
    }
  }
  if (changeIndices.length === 0) return [];

  const ranges: Array<[number, number]> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length, idx + contextLines + 1);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  return ranges.map(([start, end]) => {
    const slice = ops.slice(start, end);
    let beforeStart = 0;
    let beforeCount = 0;
    let afterStart = 0;
    let afterCount = 0;

    for (const op of slice) {
      if (op.beforeLine !== null) {
        if (beforeStart === 0) beforeStart = op.beforeLine;
        beforeCount++;
      }
      if (op.afterLine !== null) {
        if (afterStart === 0) afterStart = op.afterLine;
        afterCount++;
      }
    }

    if (beforeStart === 0) {
      for (let i = start - 1; i >= 0; i--) {
        if (ops[i]!.beforeLine !== null) {
          beforeStart = ops[i]!.beforeLine!;
          break;
        }
      }
    }
    if (afterStart === 0) {
      for (let i = start - 1; i >= 0; i--) {
        if (ops[i]!.afterLine !== null) {
          afterStart = ops[i]!.afterLine!;
          break;
        }
      }
    }

    return {
      beforeStart,
      beforeCount,
      afterStart,
      afterCount,
      ops: slice,
    };
  });
}

export function formatUnifiedDiff(hunks: readonly TextDiffHunk[], coarse = false): string {
  if (hunks.length === 0) {
    return "(no content differences)";
  }
  const lines: string[] = [];
  if (coarse) {
    lines.push("# Note: large section exceeded exact diff budget; some ranges are shown coarsely.");
  }
  for (const hunk of hunks) {
    lines.push(
      `@@ -${hunk.beforeStart},${hunk.beforeCount} +${hunk.afterStart},${hunk.afterCount} @@`,
    );
    for (const op of hunk.ops) {
      const prefix = op.kind === "delete" ? "-" : op.kind === "insert" ? "+" : " ";
      lines.push(`${prefix}${op.line}`);
    }
  }
  return lines.join("\n");
}

/**
 * Patience-anchored bounded LCS line diff (inspired by LayerFS `compare/text.rs`).
 * Guarantees bounded memory/CPU even on large documents and degrades gracefully with `coarse: true`.
 */
export function computeTextDiff(
  beforeText: string,
  afterText: string,
  opts?: { contextLines?: number; maxCells?: number },
): TextDiffResult {
  const normalizedBefore = beforeText.replace(/\r\n/g, "\n");
  const normalizedAfter = afterText.replace(/\r\n/g, "\n");
  if (normalizedBefore === normalizedAfter) {
    const lines = splitLines(normalizedAfter);
    const ops: LineDiffOp[] = lines.map((line, i) => ({
      kind: "equal",
      line,
      beforeLine: i + 1,
      afterLine: i + 1,
    }));
    return {
      ops,
      hunks: [],
      unified: "(no content differences)",
      additions: 0,
      deletions: 0,
      coarse: false,
      identical: true,
    };
  }

  const a = splitLines(normalizedBefore);
  const b = splitLines(normalizedAfter);
  const rawOps: RawSeqOp[] = [];
  const state = { coarse: false };
  diffRange(
    a,
    0,
    a.length,
    b,
    0,
    b.length,
    opts?.maxCells ?? DEFAULT_MAX_CELLS,
    rawOps,
    state,
    true,
  );

  let additions = 0;
  let deletions = 0;
  const ops: LineDiffOp[] = rawOps.map((raw) => {
    if (raw.kind === "delete") {
      deletions++;
      return {
        kind: "delete",
        line: a[raw.aIdx]!,
        beforeLine: raw.aIdx + 1,
        afterLine: null,
      };
    }
    if (raw.kind === "insert") {
      additions++;
      return {
        kind: "insert",
        line: b[raw.bIdx]!,
        beforeLine: null,
        afterLine: raw.bIdx + 1,
      };
    }
    return {
      kind: "equal",
      line: a[raw.aIdx]!,
      beforeLine: raw.aIdx + 1,
      afterLine: raw.bIdx + 1,
    };
  });

  const hunks = buildHunks(ops, opts?.contextLines ?? DEFAULT_CONTEXT_LINES);
  return {
    ops,
    hunks,
    unified: formatUnifiedDiff(hunks, state.coarse),
    additions,
    deletions,
    coarse: state.coarse,
    identical: false,
  };
}

const INLINE_TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

function tokenizeInline(text: string): string[] {
  if (!text) return [];
  return text.match(INLINE_TOKEN_RE) ?? [text];
}

/**
 * Word- and CJK-character-level inline diff for highlighting changed spans inside modified blocks.
 */
export function computeInlineDiff(
  beforeText: string,
  afterText: string,
  maxCells = 250_000,
): InlineDiffSpan[] {
  if (beforeText === afterText) {
    return beforeText ? [{ kind: "equal", text: beforeText }] : [];
  }
  const a = tokenizeInline(beforeText);
  const b = tokenizeInline(afterText);
  const rawOps: RawSeqOp[] = [];
  const state = { coarse: false };
  diffRange(a, 0, a.length, b, 0, b.length, maxCells, rawOps, state, true);

  const merged: InlineDiffSpan[] = [];
  for (const op of rawOps) {
    const piece = op.kind === "insert" ? b[op.bIdx]! : a[op.aIdx]!;
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === op.kind) {
      prev.text += piece;
    } else {
      merged.push({ kind: op.kind, text: piece });
    }
  }
  return merged;
}

const FENCE_START_RE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*).*$/;
const HEADING_BLOCK_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const LIST_ITEM_RE = /^(\s*)(- \[[ xX]\]|[-*+]|\d+\.)\s+(.*)$/;
const DIVIDER_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;
const DIRECTIVE_SINGLE_RE = /^::(child|embed)\{[^}]*\}$/;
const IMAGE_BLOCK_RE = /^!\[(?:\\.|[^\]\\])*\]\([^)\s]+\)(?:\{[^}]*\})?$/;

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

/**
 * Splits Markdown into semantic top-level blocks for Notion-style rendered diffing and activity summaries.
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];
  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = FENCE_START_RE.exec(line);
    if (fenceMatch?.[2]) {
      const markerChar = fenceMatch[2][0]!;
      const markerLen = fenceMatch[2].length;
      const language = (fenceMatch[3] ?? "").trim();
      const rawLines = [line];
      const bodyLines: string[] = [];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        rawLines.push(cur);
        const closeRe = new RegExp(`^\\s*${markerChar === "`" ? "`" : "~"}{${markerLen},}\\s*$`);
        i++;
        if (closeRe.test(cur)) {
          break;
        }
        bodyLines.push(cur);
      }
      blocks.push({
        kind: "code",
        raw: rawLines.join("\n"),
        text: bodyLines.join("\n"),
        language,
        codeBody: bodyLines.join("\n"),
      });
      continue;
    }

    // Block equation $$ ... $$
    if (trimmed === "$$") {
      const rawLines = [line];
      const bodyLines: string[] = [];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        rawLines.push(cur);
        i++;
        if (cur.trim() === "$$") break;
        bodyLines.push(cur);
      }
      blocks.push({
        kind: "equation",
        raw: rawLines.join("\n"),
        text: bodyLines.join("\n").trim(),
      });
      continue;
    }

    // Columns directive :::columns ... :::
    if (trimmed === ":::columns") {
      const rawLines = [line];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        rawLines.push(cur);
        i++;
        if (cur.trim() === ":::") break;
      }
      const raw = rawLines.join("\n");
      blocks.push({ kind: "directive", raw, text: raw });
      continue;
    }

    // Single-line directive or standalone image
    if (DIRECTIVE_SINGLE_RE.test(trimmed)) {
      blocks.push({ kind: "directive", raw: trimmed, text: trimmed });
      i++;
      continue;
    }
    if (IMAGE_BLOCK_RE.test(trimmed)) {
      blocks.push({ kind: "image", raw: trimmed, text: trimmed });
      i++;
      continue;
    }

    // Divider
    if (DIVIDER_RE.test(line)) {
      blocks.push({ kind: "divider", raw: trimmed, text: "---" });
      i++;
      continue;
    }

    // Heading
    const headingMatch = HEADING_BLOCK_RE.exec(line);
    if (headingMatch?.[1] && headingMatch[2]) {
      blocks.push({
        kind: "heading",
        raw: line,
        text: headingMatch[2].trim(),
        level: headingMatch[1].length,
      });
      i++;
      continue;
    }

    // GFM Table (header + separator + data rows)
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]!)) {
      const rawLines = [line, lines[i + 1]!];
      const tableRows: string[][] = [parseTableRow(line)];
      i += 2;
      while (i < lines.length && lines[i]!.trim().includes("|") && lines[i]!.trim() !== "") {
        rawLines.push(lines[i]!);
        tableRows.push(parseTableRow(lines[i]!));
        i++;
      }
      blocks.push({
        kind: "table",
        raw: rawLines.join("\n"),
        text: tableRows.map((r) => r.join(" | ")).join("\n"),
        tableRows,
      });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const rawLines: string[] = [];
      const textLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        rawLines.push(lines[i]!);
        textLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push({
        kind: "quote",
        raw: rawLines.join("\n"),
        text: textLines.join("\n").trim(),
      });
      continue;
    }

    // List item (each item is its own block for fine-grained Notion-like diffing)
    const listMatch = LIST_ITEM_RE.exec(line);
    if (listMatch?.[2]) {
      const indent = listMatch[1]?.length ?? 0;
      const marker = listMatch[2];
      const rawLines = [line];
      const textParts = [listMatch[3] ?? ""];
      i++;
      // Consume indented continuation lines belonging to this list item.
      while (i < lines.length) {
        const next = lines[i]!;
        const nextTrim = next.trim();
        if (!nextTrim) break;
        if (
          LIST_ITEM_RE.test(next) ||
          HEADING_BLOCK_RE.test(next) ||
          FENCE_START_RE.test(next) ||
          nextTrim.startsWith(">") ||
          DIVIDER_RE.test(next)
        ) {
          break;
        }
        if (/^\s{2,}/.test(next)) {
          rawLines.push(next);
          textParts.push(nextTrim);
          i++;
        } else {
          break;
        }
      }
      blocks.push({
        kind: "listItem",
        raw: rawLines.join("\n"),
        text: textParts.join(" ").trim(),
        listMarker: marker,
        indent,
      });
      continue;
    }

    // Paragraph (contiguous plain lines)
    const paraLines = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i]!;
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        FENCE_START_RE.test(next) ||
        HEADING_BLOCK_RE.test(next) ||
        LIST_ITEM_RE.test(next) ||
        DIVIDER_RE.test(next) ||
        nextTrim.startsWith(">") ||
        nextTrim === "$$" ||
        nextTrim === ":::columns" ||
        DIRECTIVE_SINGLE_RE.test(nextTrim) ||
        IMAGE_BLOCK_RE.test(nextTrim) ||
        (next.includes("|") && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    const raw = paraLines.join("\n");
    blocks.push({ kind: "paragraph", raw, text: raw.trim() });
  }

  return blocks;
}

function blockSimilarity(a: MarkdownBlock, b: MarkdownBlock): number {
  if (a.kind !== b.kind) {
    // Allow paragraph <-> heading or paragraph <-> quote pairing only if text is very similar.
    const compatible =
      (a.kind === "paragraph" || a.kind === "heading" || a.kind === "quote") &&
      (b.kind === "paragraph" || b.kind === "heading" || b.kind === "quote");
    if (!compatible) return 0;
  }
  const ta = tokenizeInline(a.text).filter((t) => t.trim().length > 0);
  const tb = tokenizeInline(b.text).filter((t) => t.trim().length > 0);
  if (ta.length === 0 && tb.length === 0) return 1;
  if (ta.length === 0 || tb.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const tok of ta) counts.set(tok, (counts.get(tok) ?? 0) + 1);
  let overlap = 0;
  for (const tok of tb) {
    const c = counts.get(tok) ?? 0;
    if (c > 0) {
      overlap++;
      counts.set(tok, c - 1);
    }
  }
  return (2 * overlap) / (ta.length + tb.length);
}

/**
 * Computes a structured Markdown block-level diff with Notion-style modified inline spans
 * and grouped deleted blocks.
 */
export function computeMarkdownBlockDiff(
  beforeMarkdown: string,
  afterMarkdown: string,
): MarkdownBlockDiffResult {
  const beforeBlocks = parseMarkdownBlocks(beforeMarkdown);
  const afterBlocks = parseMarkdownBlocks(afterMarkdown);

  if (beforeMarkdown.replace(/\r\n/g, "\n") === afterMarkdown.replace(/\r\n/g, "\n")) {
    return {
      items: afterBlocks.map((block) => ({ kind: "equal", block })),
      changeIndices: [],
      addedCount: 0,
      deletedCount: 0,
      modifiedCount: 0,
      coarse: false,
      identical: true,
    };
  }

  const aKeys = beforeBlocks.map((b) => `${b.kind}:${b.level ?? ""}:${b.raw}`);
  const bKeys = afterBlocks.map((b) => `${b.kind}:${b.level ?? ""}:${b.raw}`);
  const rawOps: RawSeqOp[] = [];
  const state = { coarse: false };
  diffRange(aKeys, 0, aKeys.length, bKeys, 0, bKeys.length, DEFAULT_MAX_CELLS, rawOps, state, true);

  const items: MarkdownBlockDiffItem[] = [];
  let addedCount = 0;
  let deletedCount = 0;
  let modifiedCount = 0;

  let idx = 0;
  while (idx < rawOps.length) {
    const op = rawOps[idx]!;
    if (op.kind === "equal") {
      items.push({ kind: "equal", block: afterBlocks[op.bIdx]! });
      idx++;
      continue;
    }

    // Collect contiguous delete + insert run to pair modified blocks intelligently.
    const dels: MarkdownBlock[] = [];
    const ins: MarkdownBlock[] = [];
    while (idx < rawOps.length && rawOps[idx]!.kind !== "equal") {
      const cur = rawOps[idx]!;
      if (cur.kind === "delete") {
        dels.push(beforeBlocks[cur.aIdx]!);
      } else {
        ins.push(afterBlocks[cur.bIdx]!);
      }
      idx++;
    }

    // Match deletions to insertions monotonically when similarity >= 0.35.
    const usedDel = new Set<number>();
    const pairedIns = new Map<number, number>(); // insIdx -> delIdx
    let lastDel = -1;
    for (let j = 0; j < ins.length; j++) {
      let bestDel = -1;
      let bestScore = 0.35;
      for (let d = lastDel + 1; d < dels.length; d++) {
        if (usedDel.has(d)) continue;
        const score = blockSimilarity(dels[d]!, ins[j]!);
        if (score >= bestScore) {
          bestScore = score;
          bestDel = d;
        }
      }
      if (bestDel !== -1) {
        usedDel.add(bestDel);
        pairedIns.set(j, bestDel);
        lastDel = bestDel;
      }
    }

    // Emit unpaired leading deletions before their following matched/inserted blocks.
    let delCursor = 0;
    const flushDeletedGroup = (upToExclusive: number) => {
      const group: MarkdownBlock[] = [];
      while (delCursor < upToExclusive) {
        if (!usedDel.has(delCursor)) {
          group.push(dels[delCursor]!);
        }
        delCursor++;
      }
      if (group.length > 0) {
        items.push({ kind: "deleted", blocks: group });
        deletedCount += group.length;
      }
    };

    for (let j = 0; j < ins.length; j++) {
      const matchedDel = pairedIns.get(j);
      if (matchedDel !== undefined) {
        flushDeletedGroup(matchedDel);
        delCursor = Math.max(delCursor, matchedDel + 1);
        const before = dels[matchedDel]!;
        const after = ins[j]!;
        const inlineDiff = computeInlineDiff(before.text, after.text);
        items.push({ kind: "modified", before, after, inlineDiff });
        modifiedCount++;
      } else {
        items.push({ kind: "inserted", block: ins[j]! });
        addedCount++;
      }
    }
    flushDeletedGroup(dels.length);
  }

  const changeIndices: number[] = [];
  for (let i = 0; i < items.length; i++) {
    if (items[i]!.kind !== "equal") {
      changeIndices.push(i);
    }
  }

  return {
    items,
    changeIndices,
    addedCount,
    deletedCount,
    modifiedCount,
    coarse: state.coarse,
    identical: changeIndices.length === 0,
  };
}

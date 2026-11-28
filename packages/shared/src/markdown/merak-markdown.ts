import type { NodeType } from "../schemas/node.js";

export const DEFAULT_EMBED_HEIGHT = 460;
export const MIN_EMBED_HEIGHT = 160;
export const MAX_EMBED_HEIGHT = 1200;

export type ImageAlignment = "left" | "center" | "right";

function escapeAttrValue(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ")
    .trim();
}

export function clampEmbedHeight(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_EMBED_HEIGHT;
  return Math.max(MIN_EMBED_HEIGHT, Math.min(MAX_EMBED_HEIGHT, Math.round(numeric)));
}

export function clampImageWidth(value: unknown): number | undefined {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  return Math.max(48, Math.min(2400, Math.round(numeric)));
}

export function normalizeImageAlignment(value: unknown): ImageAlignment {
  if (value === "center" || value === "right" || value === "left") {
    return value;
  }
  return "left";
}

export function clampColumnWidth(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 1;
  const clamped = Math.max(0.1, Math.min(10, numeric));
  return Math.round(clamped * 1000) / 1000;
}

export function formatChildDirective(input: {
  nodeId: string;
  nodeType: NodeType;
  title: string;
}): string {
  const safeId = escapeAttrValue(input.nodeId);
  const safeTitle = escapeAttrValue(input.title || "Untitled");
  return `::child{node="${safeId}" type="${input.nodeType}" title="${safeTitle}"}`;
}

export function formatEmbedDirective(input: {
  nodeId: string;
  height?: number;
}): string {
  const safeId = escapeAttrValue(input.nodeId);
  const safeHeight = clampEmbedHeight(input.height ?? DEFAULT_EMBED_HEIGHT);
  return `::embed{node="${safeId}" height="${safeHeight}"}`;
}

export function formatImageMarkdown(input: {
  url: string;
  caption?: string;
  previewWidth?: number;
  textAlignment?: string;
}): string {
  const caption = (input.caption ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\]/g, "\\]")
    .replace(/\r?\n/g, " ");
  const attrs: string[] = [];
  const width = clampImageWidth(input.previewWidth);
  if (width !== undefined) {
    attrs.push(`width=${width}`);
  }
  const alignment = normalizeImageAlignment(input.textAlignment);
  if (alignment !== "left") {
    attrs.push(`align=${alignment}`);
  }
  const suffix = attrs.length > 0 ? `{${attrs.join(" ")}}` : "";
  return `![${caption}](${input.url})${suffix}`;
}

export function formatColumnsDirective(
  columns: readonly { width?: number; markdown: string }[],
): string {
  const lines: string[] = [":::columns"];
  for (const col of columns) {
    const width = clampColumnWidth(col.width);
    const header = Math.abs(width - 1) <= 0.001 ? "::col" : `::col{width="${width}"}`;
    lines.push(header);
    const body = col.markdown.trim();
    if (body.length > 0) {
      lines.push(body);
    }
  }
  lines.push(":::");
  return lines.join("\n");
}

export function formatEquationBlock(latex: string): string {
  return `$$\n${latex.trim()}\n$$`;
}

export interface MarkdownHeadingInfo {
  level: number;
  heading: string;
  startLine: number;
  endLine: number;
  charCount: number;
}

export interface MarkdownDirectiveRef {
  kind: "child" | "embed" | "columns" | "image" | "equation";
  line: number;
  nodeId?: string;
  url?: string;
}

export interface MarkdownOutline {
  totalLines: number;
  totalChars: number;
  headings: MarkdownHeadingInfo[];
  directives: MarkdownDirectiveRef[];
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const CHILD_OR_EMBED_RE = /^::(child|embed)\{([^}]*)\}$/;
const IMAGE_LINE_RE = /^!\[(?:\\.|[^\]\\])*\]\(([^)\s]+)\)(?:\{[^}]*\})?$/;

function extractAttrNodeId(rawAttrs: string): string | undefined {
  const match = /(?:node|nodeId)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s}]+))/.exec(rawAttrs);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value?.trim() || undefined;
}

export function extractMarkdownOutline(markdown: string): MarkdownOutline {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.length === 0 ? [] : normalized.split("\n");
  const rawHeadings: Array<{ level: number; heading: string; startLine: number }> = [];
  const directives: MarkdownDirectiveRef[] = [];

  let fence: { marker: "`" | "~"; length: number } | null = null;
  let inMath = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNumber = i + 1;

    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch?.[1]) {
      const seq = fenceMatch[1];
      const marker = seq[0] as "`" | "~";
      if (!fence) {
        fence = { marker, length: seq.length };
      } else if (fence.marker === marker && seq.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (fence) continue;

    const trimmed = line.trim();
    if (trimmed === "$$") {
      if (!inMath) {
        directives.push({ kind: "equation", line: lineNumber });
      }
      inMath = !inMath;
      continue;
    }
    if (inMath) continue;

    if (trimmed === ":::columns") {
      directives.push({ kind: "columns", line: lineNumber });
      continue;
    }

    const directiveMatch = CHILD_OR_EMBED_RE.exec(trimmed);
    if (directiveMatch) {
      const kind = directiveMatch[1] as "child" | "embed";
      directives.push({
        kind,
        line: lineNumber,
        nodeId: extractAttrNodeId(directiveMatch[2] ?? ""),
      });
      continue;
    }

    const imageMatch = IMAGE_LINE_RE.exec(trimmed);
    if (imageMatch?.[1]) {
      directives.push({ kind: "image", line: lineNumber, url: imageMatch[1] });
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch?.[1] && headingMatch[2]) {
      rawHeadings.push({
        level: headingMatch[1].length,
        heading: headingMatch[2].trim(),
        startLine: lineNumber,
      });
    }
  }

  const headings: MarkdownHeadingInfo[] = rawHeadings.map((h, idx) => {
    let endLine = lines.length;
    for (let j = idx + 1; j < rawHeadings.length; j++) {
      if (rawHeadings[j]!.level <= h.level) {
        endLine = rawHeadings[j]!.startLine - 1;
        break;
      }
    }
    const sectionText = lines.slice(h.startLine - 1, endLine).join("\n");
    return {
      level: h.level,
      heading: h.heading,
      startLine: h.startLine,
      endLine,
      charCount: sectionText.length,
    };
  });

  return {
    totalLines: lines.length,
    totalChars: normalized.length,
    headings,
    directives,
  };
}

export function findMarkdownSectionRange(
  markdown: string,
  headingQuery: string,
): MarkdownHeadingInfo | null {
  const cleanedQuery = headingQuery.trim().replace(/^#{1,6}\s+/, "").trim();
  if (!cleanedQuery) return null;
  const outline = extractMarkdownOutline(markdown);
  const exact = outline.headings.find((h) => h.heading === cleanedQuery);
  if (exact) return exact;
  const lower = cleanedQuery.toLowerCase();
  return outline.headings.find((h) => h.heading.toLowerCase() === lower) ?? null;
}

export function sliceTextByLines(
  text: string,
  startLine?: number,
  endLine?: number,
): {
  totalLines: number;
  startLine: number;
  endLine: number;
  truncated: boolean;
  text: string;
} {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.length === 0 ? [""] : normalized.split("\n");
  const totalLines = normalized.length === 0 ? 0 : lines.length;
  if (totalLines === 0) {
    return { totalLines: 0, startLine: 1, endLine: 0, truncated: false, text: "" };
  }

  const start = Math.max(1, Math.min(totalLines, startLine ?? 1));
  const defaultEnd = Math.min(totalLines, start + 199);
  const end = Math.max(start, Math.min(totalLines, endLine ?? defaultEnd));
  const formatted = lines
    .slice(start - 1, end)
    .map((line, idx) => `L${start + idx}: ${line}`)
    .join("\n");

  return {
    totalLines,
    startLine: start,
    endLine: end,
    truncated: end < totalLines,
    text: formatted,
  };
}

export type TextEditErrorCode =
  | "PATCH_NOT_FOUND"
  | "PATCH_AMBIGUOUS"
  | "SECTION_NOT_FOUND"
  | "INVALID_LINE_RANGE";

export class TextEditError extends Error {
  readonly code: TextEditErrorCode;
  readonly details: Record<string, unknown>;

  constructor(
    code: TextEditErrorCode,
    message: string,
    details: Record<string, unknown>,
  ) {
    super(message);
    this.name = "TextEditError";
    this.code = code;
    this.details = details;
  }
}

export type TextEditOp =
  | { op: "replace_text"; find: string; replace: string; replaceAll?: boolean }
  | { op: "replace_lines"; startLine: number; endLine: number; content: string }
  | { op: "replace_section"; heading: string; content: string; keepHeading?: boolean }
  | {
      op: "insert_section";
      anchorHeading?: string;
      position?: "before" | "after" | "end";
      heading: string;
      level?: number;
      content: string;
    }
  | { op: "insert_in_section"; heading: string; position?: "start" | "end"; content: string }
  | { op: "append"; content: string }
  | { op: "prepend"; content: string }
  | { op: "replace_all"; content: string };

function findClosestLineWindows(
  haystack: string,
  needle: string,
): Array<{ startLine: number; endLine: number; preview: string }> {
  const lines = haystack.split("\n");
  const needleTokens = Array.from(
    new Set(
      needle
        .toLowerCase()
        .split(/[\s`"'.,:;()[\]{}<>]+/)
        .filter((t) => t.length >= 2),
    ),
  );
  if (needleTokens.length === 0 || lines.length === 0) return [];

  const needleLineCount = Math.max(1, Math.min(6, needle.split("\n").length));
  const scored: Array<{ startLine: number; endLine: number; score: number; preview: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const windowLines = lines.slice(i, i + needleLineCount);
    const windowText = windowLines.join("\n").toLowerCase();
    let score = 0;
    for (const token of needleTokens) {
      if (windowText.includes(token)) score++;
    }
    if (score > 0) {
      scored.push({
        startLine: i + 1,
        endLine: Math.min(lines.length, i + needleLineCount),
        score,
        preview: windowLines.join("\n").slice(0, 240),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.startLine - b.startLine);
  const picked: Array<{ startLine: number; endLine: number; preview: string }> = [];
  for (const item of scored) {
    if (picked.some((p) => Math.abs(p.startLine - item.startLine) < needleLineCount)) {
      continue;
    }
    picked.push({
      startLine: item.startLine,
      endLine: item.endLine,
      preview: item.preview,
    });
    if (picked.length >= 2) break;
  }
  return picked;
}

function findMatchContexts(
  haystack: string,
  needle: string,
): Array<{ line: number; context: string }> {
  const lines = haystack.split("\n");
  const matches: Array<{ line: number; context: string }> = [];
  let pos = 0;
  while (matches.length < 10) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    const lineNum = haystack.slice(0, idx).split("\n").length;
    const from = Math.max(0, lineNum - 2);
    const to = Math.min(lines.length, lineNum + 1);
    matches.push({
      line: lineNum,
      context: lines.slice(from, to).join("\n").slice(0, 200),
    });
    pos = idx + needle.length;
  }
  return matches;
}

export function applyTextEdits(
  original: string,
  edits: readonly TextEditOp[],
): { content: string; applied: number; lineDelta: number } {
  const normalizedOriginal = original.replace(/\r\n/g, "\n");
  const origLines = normalizedOriginal === "" ? 0 : normalizedOriginal.split("\n").length;
  let current = normalizedOriginal;

  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i]!;
    switch (edit.op) {
      case "replace_text": {
        if (!edit.find) {
          throw new TextEditError("PATCH_NOT_FOUND", `Edit #${i + 1}: "find" must not be empty.`, {
            editIndex: i,
          });
        }
        const firstIdx = current.indexOf(edit.find);
        if (firstIdx === -1) {
          throw new TextEditError(
            "PATCH_NOT_FOUND",
            `Edit #${i + 1}: target text was not found.`,
            {
              editIndex: i,
              findPreview: edit.find.slice(0, 160),
              closestMatches: findClosestLineWindows(current, edit.find),
            },
          );
        }
        if (edit.replaceAll) {
          current = current.split(edit.find).join(edit.replace);
        } else {
          const secondIdx = current.indexOf(edit.find, firstIdx + edit.find.length);
          if (secondIdx !== -1) {
            const matches = findMatchContexts(current, edit.find);
            throw new TextEditError(
              "PATCH_AMBIGUOUS",
              `Edit #${i + 1}: target text matched multiple locations (${matches.length}+). Provide more surrounding context or set replaceAll: true.`,
              {
                editIndex: i,
                matches,
              },
            );
          }
          current =
            current.slice(0, firstIdx) +
            edit.replace +
            current.slice(firstIdx + edit.find.length);
        }
        break;
      }

      case "replace_lines": {
        const lines = current === "" ? [] : current.split("\n");
        if (
          !Number.isInteger(edit.startLine) ||
          !Number.isInteger(edit.endLine) ||
          edit.startLine < 1 ||
          edit.endLine < edit.startLine ||
          edit.endLine > lines.length
        ) {
          throw new TextEditError(
            "INVALID_LINE_RANGE",
            `Edit #${i + 1}: line range ${edit.startLine}..${edit.endLine} is out of bounds (1..${lines.length}).`,
            {
              editIndex: i,
              startLine: edit.startLine,
              endLine: edit.endLine,
              totalLines: lines.length,
            },
          );
        }
        const replacement = edit.content === "" ? [] : edit.content.replace(/\r\n/g, "\n").split("\n");
        lines.splice(edit.startLine - 1, edit.endLine - edit.startLine + 1, ...replacement);
        current = lines.join("\n");
        break;
      }

      case "replace_section": {
        const range = findMarkdownSectionRange(current, edit.heading);
        if (!range) {
          const outline = extractMarkdownOutline(current);
          throw new TextEditError(
            "SECTION_NOT_FOUND",
            `Edit #${i + 1}: section heading "${edit.heading}" not found.`,
            {
              editIndex: i,
              heading: edit.heading,
              availableHeadings: outline.headings.map((h) => `${"#".repeat(h.level)} ${h.heading}`),
            },
          );
        }
        const lines = current.split("\n");
        const cleanBody = edit.content.replace(/\r\n/g, "\n").trim();
        if (edit.keepHeading === false) {
          const replacement = cleanBody ? cleanBody.split("\n") : [];
          lines.splice(range.startLine - 1, range.endLine - range.startLine + 1, ...replacement);
        } else {
          const bodyLines = cleanBody ? ["", ...cleanBody.split("\n"), ""] : [];
          lines.splice(range.startLine, range.endLine - range.startLine, ...bodyLines);
        }
        current = lines.join("\n").replace(/\n{3,}/g, "\n\n");
        break;
      }

      case "insert_section": {
        const level = Math.max(1, Math.min(6, Math.trunc(edit.level ?? 2)));
        const cleanHeading = edit.heading.trim().replace(/^#{1,6}\s+/, "");
        const cleanBody = edit.content.replace(/\r\n/g, "\n").trim();
        const sectionBlock = cleanBody
          ? `${"#".repeat(level)} ${cleanHeading}\n\n${cleanBody}`
          : `${"#".repeat(level)} ${cleanHeading}`;

        const position = edit.position ?? (edit.anchorHeading ? "after" : "end");
        if (position === "end" || !edit.anchorHeading) {
          current = current.trimEnd()
            ? `${current.trimEnd()}\n\n${sectionBlock}\n`
            : `${sectionBlock}\n`;
        } else {
          const range = findMarkdownSectionRange(current, edit.anchorHeading);
          if (!range) {
            const outline = extractMarkdownOutline(current);
            throw new TextEditError(
              "SECTION_NOT_FOUND",
              `Edit #${i + 1}: anchor heading "${edit.anchorHeading}" not found.`,
              {
                editIndex: i,
                anchorHeading: edit.anchorHeading,
                availableHeadings: outline.headings.map((h) => `${"#".repeat(h.level)} ${h.heading}`),
              },
            );
          }
          const lines = current.split("\n");
          const blockLines = sectionBlock.split("\n");
          if (position === "before") {
            lines.splice(range.startLine - 1, 0, ...blockLines, "");
          } else {
            lines.splice(range.endLine, 0, "", ...blockLines);
          }
          current = lines.join("\n").replace(/\n{3,}/g, "\n\n");
        }
        break;
      }

      case "insert_in_section": {
        const range = findMarkdownSectionRange(current, edit.heading);
        if (!range) {
          const outline = extractMarkdownOutline(current);
          throw new TextEditError(
            "SECTION_NOT_FOUND",
            `Edit #${i + 1}: section heading "${edit.heading}" not found.`,
            {
              editIndex: i,
              heading: edit.heading,
              availableHeadings: outline.headings.map((h) => `${"#".repeat(h.level)} ${h.heading}`),
            },
          );
        }
        const lines = current.split("\n");
        const blockLines = edit.content.replace(/\r\n/g, "\n").trim().split("\n");
        const insertAt = edit.position === "start" ? range.startLine : range.endLine;
        lines.splice(insertAt, 0, "", ...blockLines);
        current = lines.join("\n").replace(/\n{3,}/g, "\n\n");
        break;
      }

      case "append": {
        const addition = edit.content.replace(/\r\n/g, "\n");
        current = current.trimEnd()
          ? `${current.trimEnd()}\n\n${addition.replace(/^\n+/, "")}`
          : addition;
        break;
      }

      case "prepend": {
        const prefix = edit.content.replace(/\r\n/g, "\n");
        current = current.trimStart()
          ? `${prefix.trimEnd()}\n\n${current.replace(/^\n+/, "")}`
          : prefix;
        break;
      }

      case "replace_all": {
        current = edit.content.replace(/\r\n/g, "\n");
        break;
      }
    }
  }

  const nextLines = current === "" ? 0 : current.split("\n").length;
  return {
    content: current,
    applied: edits.length,
    lineDelta: nextLines - origLines,
  };
}

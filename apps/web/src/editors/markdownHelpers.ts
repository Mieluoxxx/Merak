import type { NodeType } from "@merak/shared";
import { isNodeType } from "./shared.js";

export const DEFAULT_EMBED_HEIGHT = 460;
export const MIN_EMBED_HEIGHT = 160;
export const MAX_EMBED_HEIGHT = 1200;

export interface MerakChildDirective {
  kind: "child";
  nodeId: string;
  nodeType: NodeType;
  title: string;
}

export interface MerakEmbedDirective {
  kind: "embed";
  nodeId: string;
  height: number;
}

export interface MerakEquationDirective {
  kind: "equation";
  latex: string;
}

export type MerakImageAlignment = "left" | "center" | "right";

export interface MerakImageDirective {
  kind: "image";
  url: string;
  caption: string;
  previewWidth?: number;
  textAlignment?: MerakImageAlignment;
}

export interface MerakColumnItem {
  width: number;
  markdown: string;
}

export interface MerakColumnsDirective {
  kind: "columns";
  columns: MerakColumnItem[];
}

export type MerakDirective = MerakChildDirective | MerakEmbedDirective;

export type MarkdownSegment =
  | { kind: "markdown"; markdown: string }
  | MerakChildDirective
  | MerakEmbedDirective
  | MerakEquationDirective
  | MerakImageDirective
  | MerakColumnsDirective;

function escapeAttrValue(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ")
    .trim();
}

function unescapeAttrValue(value: string): string {
  return value.replace(/\\(["\\])/g, "$1");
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

export function normalizeImageAlignment(value: unknown): MerakImageAlignment {
  if (value === "center" || value === "right" || value === "left") {
    return value;
  }
  return "left";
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

export function clampColumnWidth(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 1;
  const clamped = Math.max(0.1, Math.min(10, numeric));
  return Math.round(clamped * 1000) / 1000;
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

export function formatChildDirective(input: {
  nodeId: string;
  nodeType: NodeType;
  title: string;
}): string {
  const safeId = escapeAttrValue(input.nodeId);
  const safeType = isNodeType(input.nodeType) ? input.nodeType : "doc";
  const safeTitle = escapeAttrValue(input.title || "Untitled");
  return `::child{node="${safeId}" type="${safeType}" title="${safeTitle}"}`;
}

export function formatEmbedDirective(input: {
  nodeId: string;
  height?: number;
}): string {
  const safeId = escapeAttrValue(input.nodeId);
  const safeHeight = clampEmbedHeight(input.height ?? DEFAULT_EMBED_HEIGHT);
  return `::embed{node="${safeId}" height="${safeHeight}"}`;
}

function parseDirectiveAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s}]+))/g;
  for (const match of rawAttrs.matchAll(attrRegex)) {
    const key = match[1];
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (key) {
      attrs[key] = unescapeAttrValue(value);
    }
  }
  return attrs;
}

const DIRECTIVE_LINE_REGEX = /^::(child|embed)\{([^}]*)\}$/;
const IMAGE_LINE_REGEX = /^!\[((?:\\.|[^\]\\])*)\]\(([^)\s]+)\)(?:\{([^}]*)\})?$/;
const COLUMN_HEADER_REGEX = /^::col(?:\{([^}]*)\})?$/;

export function parseImageMarkdownLine(line: string): MerakImageDirective | null {
  const trimmed = line.trim();
  const match = IMAGE_LINE_REGEX.exec(trimmed);
  if (!match) return null;
  const rawCaption = match[1] ?? "";
  const url = (match[2] ?? "").trim();
  if (!url) return null;
  const caption = rawCaption.replace(/\\([\]\\])/g, "$1");
  const rawAttrs = match[3] ?? "";
  const attrs = rawAttrs ? parseDirectiveAttributes(rawAttrs) : {};
  const previewWidth = attrs.width ? clampImageWidth(attrs.width) : undefined;
  const textAlignment = attrs.align ? normalizeImageAlignment(attrs.align) : undefined;
  return {
    kind: "image",
    url,
    caption,
    ...(previewWidth !== undefined ? { previewWidth } : {}),
    ...(textAlignment !== undefined ? { textAlignment } : {}),
  };
}

export function parseMerakDirective(line: string): MerakDirective | null {
  const trimmed = line.trim();
  const match = DIRECTIVE_LINE_REGEX.exec(trimmed);
  if (!match) return null;

  const directiveName = match[1];
  const rawAttrs = match[2] ?? "";
  const attrs = parseDirectiveAttributes(rawAttrs);
  const nodeId = (attrs.node ?? attrs.nodeId ?? "").trim();
  if (!nodeId) return null;

  if (directiveName === "child") {
    const nodeType: NodeType = isNodeType(attrs.type) ? attrs.type : "doc";
    const title = (attrs.title ?? "Untitled").trim() || "Untitled";
    return {
      kind: "child",
      nodeId,
      nodeType,
      title,
    };
  }

  if (directiveName === "embed") {
    return {
      kind: "embed",
      nodeId,
      height: clampEmbedHeight(attrs.height),
    };
  }

  return null;
}

/**
 * Splits a Markdown document into standard Markdown chunks, Merak directive
 * blocks (`::child{...}` / `::embed{...}`), and display math blocks (`$$...$$`),
 * ignoring directives inside fenced code blocks.
 */
export function splitMarkdownWithDirectives(markdown: string): MarkdownSegment[] {
  if (!markdown) return [];

  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const segments: MarkdownSegment[] = [];
  let buffer: string[] = [];
  let activeFence: { marker: "`" | "~"; length: number } | null = null;
  let mathBuffer: string[] | null = null;
  let columnsCollect: {
    columns: { width: number; lines: string[] }[];
    fence: { marker: "`" | "~"; length: number } | null;
  } | null = null;

  const flushBuffer = () => {
    const text = buffer.join("\n").trim();
    if (text.length > 0) {
      segments.push({ kind: "markdown", markdown: text });
    }
    buffer = [];
  };

  for (const line of lines) {
    if (columnsCollect !== null) {
      const colFenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
      if (colFenceMatch && colFenceMatch[1]) {
        const seq = colFenceMatch[1];
        const marker = seq[0] as "`" | "~";
        if (!columnsCollect.fence) {
          columnsCollect.fence = { marker, length: seq.length };
        } else if (
          columnsCollect.fence.marker === marker &&
          seq.length >= columnsCollect.fence.length
        ) {
          columnsCollect.fence = null;
        }
        const activeCol = columnsCollect.columns[columnsCollect.columns.length - 1];
        if (activeCol) activeCol.lines.push(line);
        continue;
      }

      if (!columnsCollect.fence) {
        const trimmed = line.trim();
        if (trimmed === ":::") {
          const parsedCols: MerakColumnItem[] = columnsCollect.columns.map((col) => ({
            width: col.width,
            markdown: col.lines.join("\n").trim(),
          }));
          if (parsedCols.length > 0) {
            segments.push({ kind: "columns", columns: parsedCols });
          }
          columnsCollect = null;
          continue;
        }

        const colMatch = COLUMN_HEADER_REGEX.exec(trimmed);
        if (colMatch) {
          const rawAttrs = colMatch[1] ?? "";
          const attrs = rawAttrs ? parseDirectiveAttributes(rawAttrs) : {};
          columnsCollect.columns.push({
            width: clampColumnWidth(attrs.width),
            lines: [],
          });
          continue;
        }
      }

      const activeCol = columnsCollect.columns[columnsCollect.columns.length - 1];
      if (activeCol) {
        activeCol.lines.push(line);
      }
      continue;
    }

    if (mathBuffer !== null) {
      const trimmedMathLine = line.trim();
      if (trimmedMathLine === "$$") {
        segments.push({
          kind: "equation",
          latex: mathBuffer.join("\n").trim(),
        });
        mathBuffer = null;
      } else if (trimmedMathLine.endsWith("$$") && !trimmedMathLine.endsWith("\\$$")) {
        const beforeClose = trimmedMathLine.slice(0, -2).trimEnd();
        if (beforeClose.length > 0) {
          mathBuffer.push(beforeClose);
        }
        segments.push({
          kind: "equation",
          latex: mathBuffer.join("\n").trim(),
        });
        mathBuffer = null;
      } else {
        mathBuffer.push(line);
      }
      continue;
    }

    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch && fenceMatch[1]) {
      const seq = fenceMatch[1];
      const marker = seq[0] as "`" | "~";
      if (!activeFence) {
        activeFence = { marker, length: seq.length };
      } else if (activeFence.marker === marker && seq.length >= activeFence.length) {
        activeFence = null;
      }
      buffer.push(line);
      continue;
    }

    if (!activeFence) {
      const trimmed = line.trim();
      if (trimmed === ":::columns") {
        flushBuffer();
        columnsCollect = { columns: [], fence: null };
        continue;
      }

      if (trimmed === "$$") {
        flushBuffer();
        mathBuffer = [];
        continue;
      }

      const singleLineMath = /^\$\$(.+)\$\$$/.exec(trimmed);
      if (singleLineMath && singleLineMath[1] !== undefined && !singleLineMath[1].includes("$$")) {
        flushBuffer();
        segments.push({
          kind: "equation",
          latex: singleLineMath[1].trim(),
        });
        continue;
      }

      if (trimmed.startsWith("$$") && !trimmed.slice(2).includes("$$")) {
        flushBuffer();
        const firstLine = trimmed.slice(2).trim();
        mathBuffer = firstLine.length > 0 ? [firstLine] : [];
        continue;
      }

      const imageDirective = parseImageMarkdownLine(line);
      if (imageDirective) {
        flushBuffer();
        segments.push(imageDirective);
        continue;
      }

      const directive = parseMerakDirective(line);
      if (directive) {
        flushBuffer();
        segments.push(directive);
        continue;
      }
    }

    buffer.push(line);
  }

  if (columnsCollect !== null) {
    const parsedCols: MerakColumnItem[] = columnsCollect.columns.map((col) => ({
      width: col.width,
      markdown: col.lines.join("\n").trim(),
    }));
    if (parsedCols.length > 0) {
      segments.push({ kind: "columns", columns: parsedCols });
    }
  }

  if (mathBuffer !== null) {
    buffer.push("$$", ...mathBuffer);
  }

  flushBuffer();
  return segments;
}

export function joinMarkdownSegments(parts: readonly string[]): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join("\n\n");
}

export function extractDocExcerpt(markdown: string, maxLength = 240): string {
  const cleaned = markdown
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return (
        !parseMerakDirective(line) &&
        trimmed !== "$$" &&
        trimmed !== ":::columns" &&
        trimmed !== ":::" &&
        !COLUMN_HEADER_REGEX.test(trimmed)
      );
    })
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+)/, ""))
    .join(" ")
    .replace(/!\[([^\]]*)\]\([^)]+\)(?:\{[^}]*\})?/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*`_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "Empty document";
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

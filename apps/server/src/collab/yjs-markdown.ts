import {
  clampColumnWidth,
  clampEmbedHeight,
  clampImageWidth,
  formatChildDirective,
  formatColumnsDirective,
  formatEmbedDirective,
  formatEquationBlock,
  formatImageMarkdown,
  nodeTypeSchema,
  normalizeImageAlignment,
} from "@merak/shared";
import * as Y from "yjs";
import { getNativeCollabAddon } from "./yjs-codec.js";

const BLOCKNOTE_FRAGMENT_NAME = "document-store";

function isXmlElement(node: unknown): node is Y.XmlElement {
  return node instanceof Y.XmlElement;
}

function isXmlText(node: unknown): node is Y.XmlText {
  return node instanceof Y.XmlText;
}

function getElementChildren(parent: Y.XmlFragment | Y.XmlElement): Array<Y.XmlElement | Y.XmlText> {
  // Use toArray() (O(N) single linked-list walk) instead of indexed get(i) (O(N^2)).
  const raw = parent.toArray();
  const result: Array<Y.XmlElement | Y.XmlText> = [];
  for (let i = 0; i < raw.length; i += 1) {
    const child = raw[i];
    if (isXmlElement(child) || isXmlText(child)) {
      result.push(child);
    }
  }
  return result;
}

function readStringAttr(el: Y.XmlElement, key: string): string {
  const raw = el.getAttribute(key);
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return "";
}

function readBooleanAttr(el: Y.XmlElement, key: string): boolean {
  const raw: unknown = el.getAttribute(key);
  return raw === true || raw === "true";
}

function wrapInlineCode(text: string): string {
  let maxTicks = 0;
  let current = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "`") {
      current += 1;
      if (current > maxTicks) maxTicks = current;
    } else {
      current = 0;
    }
  }
  const fence = "`".repeat(maxTicks + 1);
  const needsSpace = text.startsWith("`") || text.endsWith("`");
  return needsSpace ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function formatLinkDestination(href: string): string {
  // CommonMark angle-bracket destinations preserve parentheses and special URL characters losslessly.
  if (/[\s()<>]/.test(href)) {
    const escaped = href.replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\s/g, "%20");
    return `<${escaped}>`;
  }
  return href;
}

function applyInlineMarks(text: string, attrs: Record<string, unknown> | undefined): string {
  if (!text || !attrs) return text;

  // Preserve leading/trailing whitespace outside emphasis markers so CommonMark parses them reliably.
  const leadingMatch = /^(\s*)/.exec(text);
  const trailingMatch = /(\s*)$/.exec(text);
  const leading = leadingMatch?.[1] ?? "";
  const trailing = trailingMatch?.[1] ?? "";
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;

  let formatted = core;
  if (attrs.code) {
    formatted = wrapInlineCode(formatted);
  } else {
    if (attrs.bold) {
      formatted = `**${formatted}**`;
    }
    if (attrs.italic) {
      formatted = `*${formatted}*`;
    }
    if (attrs.strike) {
      formatted = `~~${formatted}~~`;
    }
  }

  const linkAttr = attrs.link as { href?: unknown } | string | undefined;
  const href =
    typeof linkAttr === "string"
      ? linkAttr
      : linkAttr && typeof linkAttr === "object" && typeof linkAttr.href === "string"
        ? linkAttr.href
        : "";
  if (href) {
    formatted = `[${formatted}](${formatLinkDestination(href)})`;
  }

  return `${leading}${formatted}${trailing}`;
}

function serializeXmlText(xmlText: Y.XmlText): string {
  const delta = xmlText.toDelta() as Array<{
    insert?: unknown;
    attributes?: Record<string, unknown>;
  }>;
  let out = "";
  for (const op of delta) {
    if (typeof op.insert === "string") {
      out += applyInlineMarks(op.insert, op.attributes);
    } else if (isXmlElement(op.insert)) {
      const tag = op.insert.nodeName.toLowerCase();
      if (tag === "merakequation") {
        const latex = readStringAttr(op.insert, "latex").trim();
        if (latex) {
          out += `$${latex}$`;
        }
      } else if (tag === "hardbreak") {
        out += "\n";
      } else {
        out += serializeInlineChildren(op.insert);
      }
    }
  }
  return out;
}

function serializeInlineChildren(el: Y.XmlElement): string {
  let out = "";
  for (const child of getElementChildren(el)) {
    if (isXmlText(child)) {
      out += serializeXmlText(child);
    } else {
      const tag = child.nodeName.toLowerCase();
      if (tag === "merakequation") {
        const latex = readStringAttr(child, "latex").trim();
        if (latex) {
          out += `$${latex}$`;
        }
      } else if (tag === "hardbreak") {
        out += "\n";
      } else {
        out += serializeInlineChildren(child);
      }
    }
  }
  return out;
}

function serializePlainText(el: Y.XmlElement): string {
  let out = "";
  for (const child of getElementChildren(el)) {
    if (isXmlText(child)) {
      out += child.toString();
    } else {
      const tag = child.nodeName.toLowerCase();
      if (tag === "hardbreak") {
        out += "\n";
      } else {
        out += serializePlainText(child);
      }
    }
  }
  return out;
}

function serializeCodeBlock(el: Y.XmlElement): string {
  const language = readStringAttr(el, "language").trim();
  const code = serializePlainText(el);
  let maxFence = 2;
  const matches = code.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxFence) maxFence = run.length;
    }
  }
  const fence = "`".repeat(Math.max(3, maxFence + 1));
  return `${fence}${language}\n${code}\n${fence}`;
}

function collectTableRows(el: Y.XmlElement, rows: Y.XmlElement[]): void {
  for (const child of getElementChildren(el)) {
    if (!isXmlElement(child)) continue;
    const tag = child.nodeName.toLowerCase();
    if (tag === "tablerow") {
      rows.push(child);
    } else {
      collectTableRows(child, rows);
    }
  }
}

function serializeTable(el: Y.XmlElement): string {
  const rowEls: Y.XmlElement[] = [];
  collectTableRows(el, rowEls);
  if (rowEls.length === 0) return "";

  const matrix: string[][] = [];
  let maxCols = 0;
  for (const rowEl of rowEls) {
    const cells: string[] = [];
    for (const cellEl of getElementChildren(rowEl)) {
      if (!isXmlElement(cellEl)) continue;
      const cellTag = cellEl.nodeName.toLowerCase();
      if (cellTag !== "tablecell" && cellTag !== "tableheader") continue;
      const parts: string[] = [];
      for (const inner of getElementChildren(cellEl)) {
        if (isXmlText(inner)) {
          parts.push(serializeXmlText(inner));
        } else {
          parts.push(serializeInlineChildren(inner));
        }
      }
      const rawCell = parts.join(" ").replace(/\r?\n/g, "<br>").replace(/\|/g, "\\|").trim();
      cells.push(rawCell);
    }
    if (cells.length > maxCols) maxCols = cells.length;
    matrix.push(cells);
  }

  if (maxCols === 0) return "";
  const padRow = (cells: string[]): string => {
    const padded = [...cells];
    while (padded.length < maxCols) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };

  const lines: string[] = [];
  lines.push(padRow(matrix[0]!));
  lines.push(`| ${Array.from({ length: maxCols }, () => "---").join(" | ")} |`);
  for (let i = 1; i < matrix.length; i += 1) {
    lines.push(padRow(matrix[i]!));
  }
  return lines.join("\n");
}

function serializeColumnList(el: Y.XmlElement): string {
  const cols: Array<{ width: number; markdown: string }> = [];
  for (const child of getElementChildren(el)) {
    if (!isXmlElement(child)) continue;
    if (child.nodeName.toLowerCase() !== "column") continue;
    const width = clampColumnWidth(child.getAttribute("width"));
    const markdown = serializeContainerSequence(getElementChildren(child), 0);
    cols.push({ width, markdown });
  }
  if (cols.length === 0) return "";
  return formatColumnsDirective(cols);
}

interface SerializedBlock {
  text: string;
  isListItem: boolean;
}

function serializeBlockContainer(
  container: Y.XmlElement,
  depth: number,
  listIndex: number,
): SerializedBlock | null {
  let contentEl: Y.XmlElement | null = null;
  const nestedGroups: Y.XmlElement[] = [];

  for (const child of getElementChildren(container)) {
    if (!isXmlElement(child)) continue;
    const tag = child.nodeName.toLowerCase();
    if (tag === "blockgroup") {
      nestedGroups.push(child);
    } else if (!contentEl) {
      contentEl = child;
    }
  }

  if (!contentEl) return null;

  const indent = "  ".repeat(depth);
  const tag = contentEl.nodeName.toLowerCase();
  let mainText = "";
  let isListItem = false;

  switch (tag) {
    case "paragraph": {
      mainText = serializeInlineChildren(contentEl);
      break;
    }
    case "heading": {
      const rawLevel = Number(contentEl.getAttribute("level") ?? 1);
      const level = Number.isFinite(rawLevel) ? Math.max(1, Math.min(6, Math.round(rawLevel))) : 1;
      const inline = serializeInlineChildren(contentEl);
      mainText = inline ? `${"#".repeat(level)} ${inline}` : `${"#".repeat(level)} `;
      break;
    }
    case "bulletlistitem":
    case "togglelistitem": {
      isListItem = true;
      mainText = `${indent}- ${serializeInlineChildren(contentEl)}`;
      break;
    }
    case "numberedlistitem": {
      isListItem = true;
      mainText = `${indent}${listIndex}. ${serializeInlineChildren(contentEl)}`;
      break;
    }
    case "checklistitem": {
      isListItem = true;
      const checked = readBooleanAttr(contentEl, "checked");
      mainText = `${indent}- [${checked ? "x" : " "}] ${serializeInlineChildren(contentEl)}`;
      break;
    }
    case "quote": {
      const inline = serializeInlineChildren(contentEl);
      mainText = inline
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      break;
    }
    case "codeblock": {
      mainText = serializeCodeBlock(contentEl);
      break;
    }
    case "divider": {
      mainText = "---";
      break;
    }
    case "image": {
      const url = readStringAttr(contentEl, "url");
      if (url && !url.startsWith("blob:")) {
        mainText = formatImageMarkdown({
          url,
          caption: readStringAttr(contentEl, "caption"),
          previewWidth: clampImageWidth(contentEl.getAttribute("previewWidth")),
          textAlignment: normalizeImageAlignment(contentEl.getAttribute("textAlignment")),
        });
      }
      break;
    }
    case "table": {
      mainText = serializeTable(contentEl);
      break;
    }
    case "file":
    case "audio":
    case "video": {
      const url = readStringAttr(contentEl, "url");
      const label =
        readStringAttr(contentEl, "caption") || readStringAttr(contentEl, "name") || url;
      if (url) {
        mainText = `[${label}](${formatLinkDestination(url)})`;
      }
      break;
    }
    case "merakchild": {
      const nodeId = readStringAttr(contentEl, "nodeId");
      if (nodeId) {
        const rawType = readStringAttr(contentEl, "nodeType");
        const parsedType = nodeTypeSchema.safeParse(rawType);
        mainText = formatChildDirective({
          nodeId,
          nodeType: parsedType.success ? parsedType.data : "doc",
          title: readStringAttr(contentEl, "title") || "Untitled",
        });
      }
      break;
    }
    case "merakembed": {
      const nodeId = readStringAttr(contentEl, "nodeId");
      if (nodeId) {
        mainText = formatEmbedDirective({
          nodeId,
          height: clampEmbedHeight(contentEl.getAttribute("height")),
        });
      }
      break;
    }
    case "merakblockequation": {
      const latex = readStringAttr(contentEl, "latex").trim();
      if (latex) {
        mainText = formatEquationBlock(latex);
      }
      break;
    }
    case "columnlist": {
      mainText = serializeColumnList(contentEl);
      break;
    }
    default: {
      mainText = serializeInlineChildren(contentEl);
      break;
    }
  }

  const nestedParts: string[] = [];
  for (const group of nestedGroups) {
    const rendered = serializeContainerSequence(
      getElementChildren(group),
      isListItem ? depth + 1 : depth,
    );
    if (rendered.length > 0) {
      nestedParts.push(rendered);
    }
  }

  if (nestedParts.length === 0) {
    return { text: mainText, isListItem };
  }
  const joiner = isListItem ? "\n" : "\n\n";
  const combined = mainText ? [mainText, ...nestedParts].join(joiner) : nestedParts.join("\n\n");
  return { text: combined, isListItem };
}

function serializeContainerSequence(
  children: Array<Y.XmlElement | Y.XmlText>,
  depth: number,
): string {
  const rendered: SerializedBlock[] = [];
  let numberedCounter = 0;

  for (const child of children) {
    if (!isXmlElement(child)) continue;
    const tag = child.nodeName.toLowerCase();

    if (tag === "blockgroup") {
      numberedCounter = 0;
      const inner = serializeContainerSequence(getElementChildren(child), depth);
      if (inner.length > 0) {
        rendered.push({ text: inner, isListItem: false });
      }
      continue;
    }

    if (tag === "columnlist") {
      numberedCounter = 0;
      const colsMd = serializeColumnList(child);
      if (colsMd.length > 0) {
        rendered.push({ text: colsMd, isListItem: false });
      }
      continue;
    }

    if (tag === "blockcontainer") {
      const firstChild = getElementChildren(child).find((c) => isXmlElement(c));
      const firstTag = firstChild?.nodeName.toLowerCase();
      if (firstTag === "numberedlistitem") {
        const startAttr = Number(firstChild?.getAttribute("start"));
        if (numberedCounter === 0 && Number.isFinite(startAttr) && startAttr >= 1) {
          numberedCounter = Math.round(startAttr);
        } else {
          numberedCounter += 1;
        }
      } else {
        numberedCounter = 0;
      }

      const block = serializeBlockContainer(child, depth, numberedCounter || 1);
      if (block) {
        rendered.push(block);
      }
    }
  }

  // Filter trailing empty paragraphs while preserving intentional empty docs as "".
  const nonEmpty = rendered.filter((b) => b.text.trim().length > 0);
  if (nonEmpty.length === 0) return "";

  let output = nonEmpty[0]!.text;
  for (let i = 1; i < nonEmpty.length; i += 1) {
    const prev = nonEmpty[i - 1]!;
    const curr = nonEmpty[i]!;
    const sep = prev.isListItem && curr.isListItem ? "\n" : "\n\n";
    output += sep + curr.text;
  }
  return output;
}

/**
 * Projects a live BlockNote Y.Doc into Merak Markdown without re-hydrating a temporary Y.Doc.
 * Returns null if the document does not contain a BlockNote document-store fragment.
 */
export function projectYjsDocToMarkdown(doc: Y.Doc): string | null {
  const fragment = doc.getXmlFragment(BLOCKNOTE_FRAGMENT_NAME);
  if (fragment.length === 0) {
    return null;
  }
  const markdown = serializeContainerSequence(getElementChildren(fragment), 0);
  // Never project transient client blob URLs into persisted Markdown.
  if (markdown.includes("](blob:")) {
    return null;
  }
  return markdown;
}

/**
 * Projects a committed BlockNote Yjs document update into Merak Markdown.
 * Returns null if the update does not contain a BlockNote document-store fragment.
 */
export function projectYjsUpdateToMarkdown(mergedUpdate: Uint8Array): string | null {
  if (mergedUpdate.byteLength === 0) return null;

  const nativeAddon = getNativeCollabAddon();
  if (nativeAddon) {
    const buf = Buffer.isBuffer(mergedUpdate)
      ? mergedUpdate
      : Buffer.from(mergedUpdate.buffer, mergedUpdate.byteOffset, mergedUpdate.byteLength);
    return nativeAddon.projectYjsUpdateToMarkdown(buf);
  }

  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, mergedUpdate);
    return projectYjsDocToMarkdown(doc);
  } finally {
    doc.destroy();
  }
}

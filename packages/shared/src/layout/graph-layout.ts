import { nanoid } from "nanoid";
import {
  type CanvasEdge,
  type CanvasNode,
  type JsonCanvasDocument,
  jsonCanvasDocumentSchema,
} from "../schemas/canvas.js";
import {
  type ExcalidrawDocument,
  type ExcalidrawElementInput,
  normalizeExcalidrawDocument,
} from "../schemas/excalidraw.js";

export type GraphDirection = "LR" | "TB";
export type SemanticColor = "blue" | "green" | "yellow" | "purple" | "red" | "gray";
export type ExcalidrawShape = "rectangle" | "diamond" | "ellipse";
export type ExcalidrawStrokeStyle = "solid" | "dashed" | "dotted";

const PALETTE: Record<
  SemanticColor,
  { bg: string; stroke: string; canvasColor?: string }
> = {
  blue: { bg: "#e7f5ff", stroke: "#1971c2", canvasColor: "5" },
  green: { bg: "#ebfbee", stroke: "#2f9e44", canvasColor: "4" },
  yellow: { bg: "#fff9db", stroke: "#e8590c", canvasColor: "3" },
  purple: { bg: "#f3f0ff", stroke: "#6741d9", canvasColor: "6" },
  red: { bg: "#fff5f5", stroke: "#e03131", canvasColor: "1" },
  gray: { bg: "#f8f9fa", stroke: "#495057" },
};

export function computeCanvasImageSize(
  naturalWidth: number,
  naturalHeight: number,
  maxSide = 420,
): { width: number; height: number } {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return { width: 320, height: 240 };
  }
  const longest = Math.max(naturalWidth, naturalHeight);
  const scale = longest > maxSide ? maxSide / longest : longest < 80 ? 80 / longest : 1;
  return {
    width: Math.max(48, Math.round(naturalWidth * scale)),
    height: Math.max(48, Math.round(naturalHeight * scale)),
  };
}

function snap20(value: number): number {
  return Math.round(value / 20) * 20;
}

function ceil20(value: number): number {
  return Math.ceil(value / 20) * 20;
}

function measureLabelBox(
  label: string,
  minWidth = 180,
  minHeight = 80,
): { width: number; height: number } {
  const lines = label.split(/\r?\n/);
  let maxVisualUnits = 0;
  for (const line of lines) {
    let units = 0;
    for (const ch of line) {
      units += ch.charCodeAt(0) > 255 ? 1.75 : 1;
    }
    if (units > maxVisualUnits) maxVisualUnits = units;
  }
  const rawW = Math.max(minWidth, maxVisualUnits * 11 + 52);
  const rawH = Math.max(minHeight, lines.length * 24 + 36);
  return {
    width: ceil20(rawW),
    height: ceil20(rawH),
  };
}

interface LayoutNodeInput {
  id: string;
  label: string;
  group?: string;
  width?: number;
  height?: number;
}

interface LayoutEdgeInput {
  from: string;
  to: string;
}

interface LayoutGroupInput {
  id: string;
  label: string;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function computeLayeredRects(
  nodes: readonly LayoutNodeInput[],
  edges: readonly LayoutEdgeInput[],
  groups: readonly LayoutGroupInput[] | undefined,
  direction: GraphDirection,
  minWidth: number,
  minHeight: number,
): {
  nodeRects: Map<string, Rect>;
  groupRects: Map<string, Rect>;
} {
  const nodeIds = nodes.map((n) => n.id);
  const nodeSet = new Set(nodeIds);
  const indexById = new Map(nodeIds.map((id, idx) => [id, idx]));
  const groupOrder = new Map((groups ?? []).map((g, idx) => [g.id, idx]));

  const inDegree = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  const adj = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  for (const edge of edges) {
    if (!nodeSet.has(edge.from) || !nodeSet.has(edge.to) || edge.from === edge.to) {
      continue;
    }
    adj.get(edge.from)!.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const layerOf = new Map<string, number>();
  const remaining = new Set(nodeIds);
  const queue: string[] = [];

  for (const id of nodeIds) {
    if ((inDegree.get(id) ?? 0) === 0) {
      queue.push(id);
      layerOf.set(id, 0);
    }
  }

  // Kahn's topological layering with minimum-in-degree cycle breaking so cyclic diagrams still lay out cleanly.
  while (remaining.size > 0) {
    if (queue.length === 0) {
      let bestId = "";
      let bestDeg = Number.POSITIVE_INFINITY;
      for (const id of remaining) {
        const deg = inDegree.get(id) ?? 0;
        if (deg < bestDeg) {
          bestDeg = deg;
          bestId = id;
        }
      }
      queue.push(bestId);
      if (!layerOf.has(bestId)) layerOf.set(bestId, 0);
    }

    const current = queue.shift()!;
    if (!remaining.has(current)) continue;
    remaining.delete(current);
    const curLayer = layerOf.get(current) ?? 0;

    for (const next of adj.get(current) ?? []) {
      if (!remaining.has(next)) continue;
      layerOf.set(next, Math.max(layerOf.get(next) ?? 0, curLayer + 1));
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg <= 0) {
        queue.push(next);
      }
    }
  }

  const layers = new Map<number, LayoutNodeInput[]>();
  for (const node of nodes) {
    const layer = layerOf.get(node.id) ?? 0;
    const list = layers.get(layer) ?? [];
    list.push(node);
    layers.set(layer, list);
  }

  const sizeMap = new Map<string, { width: number; height: number }>();
  for (const node of nodes) {
    const measured = measureLabelBox(node.label, minWidth, minHeight);
    sizeMap.set(node.id, {
      width: node.width ? ceil20(node.width) : measured.width,
      height: node.height ? ceil20(node.height) : measured.height,
    });
  }

  const sortedLayerNums = [...layers.keys()].sort((a, b) => a - b);
  for (const l of sortedLayerNums) {
    layers.get(l)!.sort((a, b) => {
      const ga = a.group ? (groupOrder.get(a.group) ?? 999) : 999;
      const gb = b.group ? (groupOrder.get(b.group) ?? 999) : 999;
      if (ga !== gb) return ga - gb;
      return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0);
    });
  }

  const primaryGap = 120;
  const secondaryGap = 80;
  const nodeRects = new Map<string, Rect>();

  const layerPrimaryMax = new Map<number, number>();
  const layerSecondaryTotal = new Map<number, number>();
  let maxSecondaryTotal = 0;

  for (const l of sortedLayerNums) {
    const items = layers.get(l)!;
    let pMax = 0;
    let sTotal = 0;
    for (let idx = 0; idx < items.length; idx++) {
      const sz = sizeMap.get(items[idx]!.id)!;
      const p = direction === "LR" ? sz.width : sz.height;
      const s = direction === "LR" ? sz.height : sz.width;
      if (p > pMax) pMax = p;
      sTotal += s + (idx > 0 ? secondaryGap : 0);
    }
    layerPrimaryMax.set(l, pMax);
    layerSecondaryTotal.set(l, sTotal);
    if (sTotal > maxSecondaryTotal) maxSecondaryTotal = sTotal;
  }

  let cursorPrimary = 100;
  for (const l of sortedLayerNums) {
    const items = layers.get(l)!;
    const pMax = layerPrimaryMax.get(l)!;
    const sTotal = layerSecondaryTotal.get(l)!;
    let cursorSecondary = 100 + snap20((maxSecondaryTotal - sTotal) / 2);

    for (const node of items) {
      const sz = sizeMap.get(node.id)!;
      if (direction === "LR") {
        nodeRects.set(node.id, {
          x: snap20(cursorPrimary),
          y: snap20(cursorSecondary),
          width: sz.width,
          height: sz.height,
        });
        cursorSecondary += sz.height + secondaryGap;
      } else {
        nodeRects.set(node.id, {
          x: snap20(cursorSecondary),
          y: snap20(cursorPrimary),
          width: sz.width,
          height: sz.height,
        });
        cursorSecondary += sz.width + secondaryGap;
      }
    }
    cursorPrimary += pMax + primaryGap;
  }

  const groupRects = new Map<string, Rect>();
  if (groups && groups.length > 0) {
    for (const g of groups) {
      const members = nodes.filter((n) => n.group === g.id);
      if (members.length === 0) continue;
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const m of members) {
        const r = nodeRects.get(m.id);
        if (!r) continue;
        minX = Math.min(minX, r.x);
        minY = Math.min(minY, r.y);
        maxX = Math.max(maxX, r.x + r.width);
        maxY = Math.max(maxY, r.y + r.height);
      }
      groupRects.set(g.id, {
        x: snap20(minX - 40),
        y: snap20(minY - 60),
        width: ceil20(maxX - minX + 80),
        height: ceil20(maxY - minY + 100),
      });
    }
  }

  return { nodeRects, groupRects };
}

type Side = "top" | "right" | "bottom" | "left";

function getAnchorPoint(rect: Rect, side: Side): { x: number; y: number } {
  switch (side) {
    case "top":
      return { x: rect.x + rect.width / 2, y: rect.y };
    case "right":
      return { x: rect.x + rect.width, y: rect.y + rect.height / 2 };
    case "bottom":
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height };
    case "left":
      return { x: rect.x, y: rect.y + rect.height / 2 };
  }
}

function pickEdgeSides(
  src: Rect,
  dst: Rect,
  preferredDirection: GraphDirection = "LR",
): { fromSide: Side; toSide: Side } {
  const srcCx = src.x + src.width / 2;
  const srcCy = src.y + src.height / 2;
  const dstCx = dst.x + dst.width / 2;
  const dstCy = dst.y + dst.height / 2;
  const dx = dstCx - srcCx;
  const dy = dstCy - srcCy;

  if (preferredDirection === "LR") {
    if (dst.x >= src.x + src.width - 10) return { fromSide: "right", toSide: "left" };
    if (src.x >= dst.x + dst.width - 10) return { fromSide: "left", toSide: "right" };
    return dy >= 0 ? { fromSide: "bottom", toSide: "top" } : { fromSide: "top", toSide: "bottom" };
  }

  if (dst.y >= src.y + src.height - 10) return { fromSide: "bottom", toSide: "top" };
  if (src.y >= dst.y + dst.height - 10) return { fromSide: "top", toSide: "bottom" };
  return dx >= 0 ? { fromSide: "right", toSide: "left" } : { fromSide: "left", toSide: "right" };
}

// ---------------------------------------------------------------------------
// Excalidraw Graph Layout, Outline & Patching
// ---------------------------------------------------------------------------

export interface ExcalidrawGraphInput {
  direction?: GraphDirection;
  groups?: Array<{
    id: string;
    label: string;
    color?: SemanticColor;
  }>;
  nodes: Array<{
    id: string;
    label: string;
    shape?: ExcalidrawShape;
    color?: SemanticColor;
    group?: string;
  }>;
  edges: Array<{
    id?: string;
    from: string;
    to: string;
    label?: string;
    style?: ExcalidrawStrokeStyle;
  }>;
}

export function layoutExcalidrawGraph(input: ExcalidrawGraphInput): ExcalidrawDocument {
  const direction = input.direction ?? "LR";
  const { nodeRects, groupRects } = computeLayeredRects(
    input.nodes,
    input.edges,
    input.groups,
    direction,
    180,
    80,
  );

  const elements: ExcalidrawElementInput[] = [];
  const boundMap = new Map<string, Array<{ id: string; type: "arrow" | "text" }>>();
  const pushBound = (targetId: string, ref: { id: string; type: "arrow" | "text" }) => {
    const list = boundMap.get(targetId) ?? [];
    list.push(ref);
    boundMap.set(targetId, list);
  };

  for (const g of input.groups ?? []) {
    const rect = groupRects.get(g.id);
    if (!rect) continue;
    const palette = PALETTE[g.color ?? "gray"];
    const groupBoxId = `group-${g.id}`;
    const labelId = `${groupBoxId}-label`;
    elements.push({
      id: groupBoxId,
      type: "rectangle",
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      strokeColor: palette.stroke,
      backgroundColor: palette.bg,
      fillStyle: "solid",
      strokeStyle: "dashed",
      strokeWidth: 1,
      opacity: 45,
    });
    elements.push({
      id: labelId,
      type: "text",
      x: rect.x + 16,
      y: rect.y + 14,
      width: Math.max(120, rect.width - 32),
      height: 26,
      text: g.label,
      fontSize: 16,
      strokeColor: palette.stroke,
      textAlign: "left",
      verticalAlign: "top",
    });
  }

  for (const node of input.nodes) {
    const rect = nodeRects.get(node.id)!;
    const palette = PALETTE[node.color ?? "blue"];
    const textId = `${node.id}-text`;
    pushBound(node.id, { id: textId, type: "text" });

    elements.push({
      id: node.id,
      type: node.shape ?? "rectangle",
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      strokeColor: palette.stroke,
      backgroundColor: palette.bg,
      fillStyle: "solid",
      strokeWidth: 2,
      roundness: node.shape === "diamond" || node.shape === "ellipse" ? null : { type: 3 },
    });

    const lines = node.label.split(/\r?\n/).length;
    const textHeight = lines * 24;
    elements.push({
      id: textId,
      type: "text",
      x: rect.x + 16,
      y: rect.y + Math.round((rect.height - textHeight) / 2),
      width: Math.max(60, rect.width - 32),
      height: textHeight,
      text: node.label,
      fontSize: 18,
      strokeColor: "#1e1e1e",
      textAlign: "center",
      verticalAlign: "middle",
      containerId: node.id,
    });
  }

  for (let i = 0; i < input.edges.length; i++) {
    const edge = input.edges[i]!;
    const srcRect = nodeRects.get(edge.from);
    const dstRect = nodeRects.get(edge.to);
    if (!srcRect || !dstRect) continue;

    const arrowId = edge.id?.trim() || `arrow-${edge.from}-${edge.to}-${i + 1}`;
    const { fromSide, toSide } = pickEdgeSides(srcRect, dstRect, direction);
    const startPt = getAnchorPoint(srcRect, fromSide);
    const endPt = getAnchorPoint(dstRect, toSide);
    const dx = endPt.x - startPt.x;
    const dy = endPt.y - startPt.y;

    pushBound(edge.from, { id: arrowId, type: "arrow" });
    pushBound(edge.to, { id: arrowId, type: "arrow" });

    elements.push({
      id: arrowId,
      type: "arrow",
      x: startPt.x,
      y: startPt.y,
      width: Math.abs(dx),
      height: Math.abs(dy),
      points: [
        [0, 0],
        [dx, dy],
      ],
      strokeColor: "#1e1e1e",
      strokeStyle: edge.style ?? "solid",
      strokeWidth: 2,
      startBinding: { elementId: edge.from, focus: 0, gap: 6 },
      endBinding: { elementId: edge.to, focus: 0, gap: 6 },
    });

    if (edge.label?.trim()) {
      const labelId = `${arrowId}-label`;
      pushBound(arrowId, { id: labelId, type: "text" });
      elements.push({
        id: labelId,
        type: "text",
        x: Math.round(startPt.x + dx / 2 - 60),
        y: Math.round(startPt.y + dy / 2 - 14),
        width: 120,
        height: 24,
        text: edge.label.trim(),
        fontSize: 14,
        strokeColor: "#495057",
        textAlign: "center",
        verticalAlign: "middle",
        containerId: arrowId,
      });
    }
  }

  for (const el of elements) {
    if (el.id && boundMap.has(el.id)) {
      el.boundElements = boundMap.get(el.id)!;
    }
  }

  return normalizeExcalidrawDocument({
    type: "excalidraw",
    version: 2,
    elements,
    appState: { gridSize: 20, viewBackgroundColor: "#ffffff" },
    files: {},
  });
}

export interface ExcalidrawOutline {
  elementCount: number;
  fileCount: number;
  elements: Array<{
    id: string;
    type: string;
    x: number;
    y: number;
    width: number;
    height: number;
    text?: string;
    containerId?: string | null;
    startBindingElementId?: string | null;
    endBindingElementId?: string | null;
  }>;
}

export function extractExcalidrawOutline(contentJson: string): ExcalidrawOutline {
  try {
    const parsed = JSON.parse(contentJson) as {
      elements?: Array<Record<string, unknown>>;
      files?: Record<string, unknown>;
    };
    const rawElements = Array.isArray(parsed.elements) ? parsed.elements : [];
    const active = rawElements.filter((el) => el && el.isDeleted !== true);
    return {
      elementCount: active.length,
      fileCount: parsed.files && typeof parsed.files === "object" ? Object.keys(parsed.files).length : 0,
      elements: active.map((el) => ({
        id: String(el.id ?? ""),
        type: String(el.type ?? "unknown"),
        x: Math.round(Number(el.x ?? 0)),
        y: Math.round(Number(el.y ?? 0)),
        width: Math.round(Number(el.width ?? 0)),
        height: Math.round(Number(el.height ?? 0)),
        ...(typeof el.text === "string" && el.text.length > 0 ? { text: el.text } : {}),
        ...(typeof el.containerId === "string" ? { containerId: el.containerId } : {}),
        ...(el.startBinding && typeof el.startBinding === "object"
          ? { startBindingElementId: String((el.startBinding as { elementId?: unknown }).elementId ?? "") }
          : {}),
        ...(el.endBinding && typeof el.endBinding === "object"
          ? { endBindingElementId: String((el.endBinding as { elementId?: unknown }).elementId ?? "") }
          : {}),
      })),
    };
  } catch {
    return { elementCount: 0, fileCount: 0, elements: [] };
  }
}

export type ExcalidrawPatchOp =
  | {
      op: "add";
      element: ExcalidrawElementInput;
      label?: string;
    }
  | {
      op: "update";
      id: string;
      changes: Record<string, unknown>;
    }
  | {
      op: "move";
      id: string;
      dx?: number;
      dy?: number;
      x?: number;
      y?: number;
    }
  | {
      op: "delete";
      id: string;
    }
  | {
      op: "connect";
      id?: string;
      fromId: string;
      toId: string;
      label?: string;
      style?: ExcalidrawStrokeStyle;
    };

export function patchExcalidrawDocument(
  existingJson: string,
  ops: readonly ExcalidrawPatchOp[],
): ExcalidrawDocument {
  let parsed: {
    elements?: Array<Record<string, unknown>>;
    appState?: Record<string, unknown>;
    files?: Record<string, unknown>;
  } = {};

  if (existingJson.trim()) {
    parsed = JSON.parse(existingJson) as typeof parsed;
  }

  let elements: Array<Record<string, unknown>> = Array.isArray(parsed.elements)
    ? parsed.elements.map((el) => ({ ...el }))
    : [];

  const findById = (id: string) => elements.find((el) => el.id === id && el.isDeleted !== true);

  const refreshBoundArrows = (targetId: string) => {
    const target = findById(targetId);
    if (!target) return;
    const targetRect: Rect = {
      x: Number(target.x ?? 0),
      y: Number(target.y ?? 0),
      width: Number(target.width ?? 180),
      height: Number(target.height ?? 80),
    };

    for (const el of elements) {
      if (el.type !== "arrow" && el.type !== "line") continue;
      const sb = el.startBinding as { elementId?: string } | null | undefined;
      const eb = el.endBinding as { elementId?: string } | null | undefined;
      if (sb?.elementId !== targetId && eb?.elementId !== targetId) continue;

      const src = sb?.elementId ? findById(sb.elementId) : null;
      const dst = eb?.elementId ? findById(eb.elementId) : null;
      if (!src || !dst) continue;

      const sRect: Rect = {
        x: Number(src.x ?? 0),
        y: Number(src.y ?? 0),
        width: Number(src.width ?? 180),
        height: Number(src.height ?? 80),
      };
      const dRect: Rect = {
        x: Number(dst.x ?? 0),
        y: Number(dst.y ?? 0),
        width: Number(dst.width ?? 180),
        height: Number(dst.height ?? 80),
      };
      const { fromSide, toSide } = pickEdgeSides(sRect, dRect);
      const sp = getAnchorPoint(sRect, fromSide);
      const ep = getAnchorPoint(dRect, toSide);
      el.x = sp.x;
      el.y = sp.y;
      el.width = Math.abs(ep.x - sp.x);
      el.height = Math.abs(ep.y - sp.y);
      el.points = [
        [0, 0],
        [ep.x - sp.x, ep.y - sp.y],
      ];
    }
    void targetRect;
  };

  for (const op of ops) {
    switch (op.op) {
      case "add": {
        const id = op.element.id?.trim() || `el_${nanoid(10)}`;
        const newEl: Record<string, unknown> = {
          ...op.element,
          id,
        };
        if (op.label && op.element.type !== "text") {
          const textId = `${id}-text`;
          const w = Number(newEl.width ?? 180);
          const h = Number(newEl.height ?? 80);
          const x = Number(newEl.x ?? 0);
          const y = Number(newEl.y ?? 0);
          const existingBound = Array.isArray(newEl.boundElements)
            ? (newEl.boundElements as Array<{ id: string; type: "arrow" | "text" }>)
            : [];
          newEl.boundElements = [...existingBound, { id: textId, type: "text" }];
          elements.push(newEl);
          elements.push({
            id: textId,
            type: "text",
            x: x + 16,
            y: y + Math.round((h - 24) / 2),
            width: Math.max(60, w - 32),
            height: 24,
            text: op.label,
            fontSize: 18,
            textAlign: "center",
            verticalAlign: "middle",
            containerId: id,
          });
        } else {
          elements.push(newEl);
        }
        break;
      }

      case "update": {
        const target = findById(op.id);
        if (!target) {
          throw new Error(`Excalidraw element "${op.id}" not found.`);
        }
        const { text: nextText, ...rest } = op.changes;
        Object.assign(target, rest);
        if (typeof nextText === "string") {
          if (target.type === "text") {
            target.text = nextText;
            target.originalText = nextText;
          } else {
            const boundText = elements.find(
              (el) => el.type === "text" && el.containerId === op.id && el.isDeleted !== true,
            );
            if (boundText) {
              boundText.text = nextText;
              boundText.originalText = nextText;
            }
          }
        }
        if ("x" in rest || "y" in rest || "width" in rest || "height" in rest) {
          refreshBoundArrows(op.id);
        }
        break;
      }

      case "move": {
        const target = findById(op.id);
        if (!target) {
          throw new Error(`Excalidraw element "${op.id}" not found.`);
        }
        const oldX = Number(target.x ?? 0);
        const oldY = Number(target.y ?? 0);
        const nextX = op.x !== undefined ? op.x : oldX + (op.dx ?? 0);
        const nextY = op.y !== undefined ? op.y : oldY + (op.dy ?? 0);
        const deltaX = nextX - oldX;
        const deltaY = nextY - oldY;
        target.x = nextX;
        target.y = nextY;

        for (const el of elements) {
          if (el.containerId === op.id && el.isDeleted !== true) {
            el.x = Number(el.x ?? 0) + deltaX;
            el.y = Number(el.y ?? 0) + deltaY;
          }
        }
        refreshBoundArrows(op.id);
        break;
      }

      case "delete": {
        const deletedIds = new Set<string>([op.id]);
        for (const el of elements) {
          if (el.containerId === op.id && typeof el.id === "string") {
            deletedIds.add(el.id);
          }
        }
        elements = elements.filter((el) => {
          const id = typeof el.id === "string" ? el.id : "";
          if (deletedIds.has(id)) return false;
          if (el.type === "arrow") {
            const sb = el.startBinding as { elementId?: string } | null | undefined;
            const eb = el.endBinding as { elementId?: string } | null | undefined;
            if (
              (sb?.elementId && deletedIds.has(sb.elementId)) ||
              (eb?.elementId && deletedIds.has(eb.elementId))
            ) {
              return false;
            }
          }
          return true;
        });
        for (const el of elements) {
          if (Array.isArray(el.boundElements)) {
            el.boundElements = (el.boundElements as Array<{ id: string; type: string }>).filter(
              (b) => !deletedIds.has(b.id),
            );
          }
        }
        break;
      }

      case "connect": {
        const src = findById(op.fromId);
        const dst = findById(op.toId);
        if (!src) throw new Error(`Source element "${op.fromId}" not found.`);
        if (!dst) throw new Error(`Target element "${op.toId}" not found.`);

        const sRect: Rect = {
          x: Number(src.x ?? 0),
          y: Number(src.y ?? 0),
          width: Number(src.width ?? 180),
          height: Number(src.height ?? 80),
        };
        const dRect: Rect = {
          x: Number(dst.x ?? 0),
          y: Number(dst.y ?? 0),
          width: Number(dst.width ?? 180),
          height: Number(dst.height ?? 80),
        };
        const { fromSide, toSide } = pickEdgeSides(sRect, dRect);
        const sp = getAnchorPoint(sRect, fromSide);
        const ep = getAnchorPoint(dRect, toSide);
        const dx = ep.x - sp.x;
        const dy = ep.y - sp.y;
        const arrowId = op.id?.trim() || `arrow-${nanoid(8)}`;

        const appendBound = (target: Record<string, unknown>, refId: string) => {
          const cur = Array.isArray(target.boundElements)
            ? [...(target.boundElements as Array<{ id: string; type: string }>)]
            : [];
          cur.push({ id: refId, type: "arrow" });
          target.boundElements = cur;
        };
        appendBound(src, arrowId);
        appendBound(dst, arrowId);

        const arrowEl: Record<string, unknown> = {
          id: arrowId,
          type: "arrow",
          x: sp.x,
          y: sp.y,
          width: Math.abs(dx),
          height: Math.abs(dy),
          points: [
            [0, 0],
            [dx, dy],
          ],
          strokeStyle: op.style ?? "solid",
          startBinding: { elementId: op.fromId, focus: 0, gap: 6 },
          endBinding: { elementId: op.toId, focus: 0, gap: 6 },
        };
        if (op.label?.trim()) {
          const labelId = `${arrowId}-label`;
          arrowEl.boundElements = [{ id: labelId, type: "text" }];
          elements.push(arrowEl);
          elements.push({
            id: labelId,
            type: "text",
            x: Math.round(sp.x + dx / 2 - 60),
            y: Math.round(sp.y + dy / 2 - 14),
            width: 120,
            height: 24,
            text: op.label.trim(),
            fontSize: 14,
            textAlign: "center",
            verticalAlign: "middle",
            containerId: arrowId,
          });
        } else {
          elements.push(arrowEl);
        }
        break;
      }
    }
  }

  return normalizeExcalidrawDocument({
    type: "excalidraw",
    version: 2,
    elements: elements as unknown as ExcalidrawElementInput[],
    appState: parsed.appState ?? { gridSize: 20, viewBackgroundColor: "#ffffff" },
    files: parsed.files ?? {},
  });
}

// ---------------------------------------------------------------------------
// JSON Canvas Graph Layout, Outline & Patching
// ---------------------------------------------------------------------------

export interface CanvasGraphInput {
  direction?: GraphDirection;
  groups?: Array<{
    id: string;
    label: string;
    color?: SemanticColor;
  }>;
  nodes: Array<{
    id: string;
    type: "text" | "file" | "link";
    text?: string;
    file?: string;
    nodeId?: string;
    mediaId?: string;
    url?: string;
    color?: SemanticColor;
    group?: string;
    width?: number;
    height?: number;
  }>;
  edges: Array<{
    id?: string;
    from: string;
    to: string;
    label?: string;
    color?: SemanticColor;
  }>;
}

export function layoutCanvasGraph(input: CanvasGraphInput): JsonCanvasDocument {
  const direction = input.direction ?? "LR";
  const layoutInputs: LayoutNodeInput[] = input.nodes.map((n) => {
    const label =
      n.type === "text"
        ? (n.text ?? n.id)
        : n.type === "file"
          ? n.file ?? n.id
          : n.url ?? n.id;
    return {
      id: n.id,
      label,
      group: n.group,
      width: n.width ?? (n.type === "text" ? 320 : 280),
      height: n.height ?? (n.type === "text" ? undefined : 180),
    };
  });

  const { nodeRects, groupRects } = computeLayeredRects(
    layoutInputs,
    input.edges,
    input.groups,
    direction,
    260,
    140,
  );

  const canvasNodes: CanvasNode[] = [];
  for (const g of input.groups ?? []) {
    const rect = groupRects.get(g.id);
    if (!rect) continue;
    const color = g.color ? PALETTE[g.color].canvasColor : undefined;
    canvasNodes.push({
      id: g.id,
      type: "group",
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      label: g.label,
      ...(color ? { color } : {}),
    });
  }

  for (const n of input.nodes) {
    const rect = nodeRects.get(n.id)!;
    const color = n.color ? PALETTE[n.color].canvasColor : undefined;
    if (n.type === "text") {
      canvasNodes.push({
        id: n.id,
        type: "text",
        text: n.text ?? "",
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        ...(color ? { color } : {}),
      });
    } else if (n.type === "file") {
      canvasNodes.push({
        id: n.id,
        type: "file",
        file: n.file ?? (n.mediaId ? `/api/media/${n.mediaId}` : n.nodeId ?? n.id),
        ...(n.nodeId ? { nodeId: n.nodeId } : {}),
        ...(n.mediaId ? { mediaId: n.mediaId } : {}),
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        ...(color ? { color } : {}),
      });
    } else {
      canvasNodes.push({
        id: n.id,
        type: "link",
        url: n.url ?? "https://example.com",
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        ...(color ? { color } : {}),
      });
    }
  }

  const canvasEdges: CanvasEdge[] = [];
  for (let i = 0; i < input.edges.length; i++) {
    const e = input.edges[i]!;
    const src = nodeRects.get(e.from);
    const dst = nodeRects.get(e.to);
    if (!src || !dst) continue;
    const { fromSide, toSide } = pickEdgeSides(src, dst, direction);
    const color = e.color ? PALETTE[e.color].canvasColor : undefined;
    canvasEdges.push({
      id: e.id?.trim() || `edge-${e.from}-${e.to}-${i + 1}`,
      fromNode: e.from,
      fromSide,
      toNode: e.to,
      toSide,
      toEnd: "arrow",
      ...(color ? { color } : {}),
      ...(e.label ? { label: e.label } : {}),
    });
  }

  return jsonCanvasDocumentSchema.parse({ nodes: canvasNodes, edges: canvasEdges });
}

export interface CanvasOutline {
  nodeCount: number;
  edgeCount: number;
  nodes: Array<{
    id: string;
    type: CanvasNode["type"];
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
    nodeId?: string;
    mediaId?: string;
  }>;
  edges: Array<{
    id: string;
    fromNode: string;
    toNode: string;
    label?: string;
  }>;
}

export function extractCanvasOutline(contentJson: string): CanvasOutline {
  try {
    const parsed = jsonCanvasDocumentSchema.safeParse(JSON.parse(contentJson));
    if (!parsed.success) return { nodeCount: 0, edgeCount: 0, nodes: [], edges: [] };
    return {
      nodeCount: parsed.data.nodes.length,
      edgeCount: parsed.data.edges.length,
      nodes: parsed.data.nodes.map((n) => ({
        id: n.id,
        type: n.type,
        label:
          n.type === "text"
            ? n.text.slice(0, 120)
            : n.type === "file"
              ? n.file
              : n.type === "link"
                ? n.url
                : n.label ?? "",
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        ...(n.type === "file" && n.nodeId ? { nodeId: n.nodeId } : {}),
        ...(n.type === "file" && n.mediaId ? { mediaId: n.mediaId } : {}),
      })),
      edges: parsed.data.edges.map((e) => ({
        id: e.id,
        fromNode: e.fromNode,
        toNode: e.toNode,
        ...(e.label ? { label: e.label } : {}),
      })),
    };
  } catch {
    return { nodeCount: 0, edgeCount: 0, nodes: [], edges: [] };
  }
}

export type CanvasPatchOp =
  | { op: "add_node"; node: CanvasNode }
  | { op: "update_node"; id: string; changes: Record<string, unknown> }
  | { op: "delete_node"; id: string }
  | { op: "add_edge"; edge: CanvasEdge }
  | { op: "update_edge"; id: string; changes: Record<string, unknown> }
  | { op: "delete_edge"; id: string };

export function patchCanvasDocument(
  existingJson: string,
  ops: readonly CanvasPatchOp[],
): JsonCanvasDocument {
  const initial: JsonCanvasDocument = existingJson.trim()
    ? jsonCanvasDocumentSchema.parse(JSON.parse(existingJson))
    : { nodes: [], edges: [] };

  let nodes: Array<Record<string, unknown>> = initial.nodes.map((n) => ({ ...n }));
  let edges: Array<Record<string, unknown>> = initial.edges.map((e) => ({ ...e }));

  for (const op of ops) {
    switch (op.op) {
      case "add_node": {
        if (nodes.some((n) => n.id === op.node.id)) {
          throw new Error(`Canvas node "${op.node.id}" already exists.`);
        }
        nodes.push({ ...op.node });
        break;
      }
      case "update_node": {
        const target = nodes.find((n) => n.id === op.id);
        if (!target) throw new Error(`Canvas node "${op.id}" not found.`);
        Object.assign(target, op.changes);
        break;
      }
      case "delete_node": {
        nodes = nodes.filter((n) => n.id !== op.id);
        edges = edges.filter((e) => e.fromNode !== op.id && e.toNode !== op.id);
        break;
      }
      case "add_edge": {
        if (edges.some((e) => e.id === op.edge.id)) {
          throw new Error(`Canvas edge "${op.edge.id}" already exists.`);
        }
        edges.push({ ...op.edge });
        break;
      }
      case "update_edge": {
        const target = edges.find((e) => e.id === op.id);
        if (!target) throw new Error(`Canvas edge "${op.id}" not found.`);
        Object.assign(target, op.changes);
        break;
      }
      case "delete_edge": {
        edges = edges.filter((e) => e.id !== op.id);
        break;
      }
    }
  }

  return jsonCanvasDocumentSchema.parse({ nodes, edges });
}

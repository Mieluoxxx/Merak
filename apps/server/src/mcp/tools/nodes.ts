import {
  computeTextDiff,
  extractCanvasOutline,
  extractExcalidrawOutline,
  extractMarkdownOutline,
  findMarkdownSectionRange,
  jsonCanvasDocumentSchema,
  layoutCanvasGraph,
  layoutExcalidrawGraph,
  nodePropertiesSchema,
  nodePropertyValueSchema,
  nodeTypeSchema,
  rankAfter,
  rankBefore,
  rankBetween,
  sliceTextByLines,
  type CanvasGraphInput,
  type ExcalidrawGraphInput,
  type NodeDetailDto,
} from "@merak/shared";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppServices, AuthContext } from "../../services/types.js";
import {
  McpNotFoundError,
  McpScopeError,
  McpValidationError,
  ToolReceipt,
  runTool,
} from "../errors.js";
import {
  assertSpaceAccess,
  assertWritePermission,
  isWriteAllowed,
} from "../scopes.js";
import {
  createNodesOutputSchema,
  manageNodeOutputSchema,
  nodeRevisionsOutputSchema,
  readNodeOutputSchema,
} from "./output-schemas.js";
import {
  getSiblingsForParent,
  inspectMarkdownContent,
  isDescendantInTree,
  findNodeInTree,
  toNodeReceiptSummary,
  verifyParentNode,
} from "./shared.js";

const SMALL_NODE_AUTO_FULL_CHARS = 4000;
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;

interface IdempotencyEntry {
  expiresAtMs: number;
  receipt: Record<string, unknown>;
}

const batchCreateIdempotencyCache = new Map<string, IdempotencyEntry>();

function pruneIdempotencyCache(nowMs = Date.now()): void {
  for (const [key, entry] of batchCreateIdempotencyCache.entries()) {
    if (entry.expiresAtMs <= nowMs) {
      batchCreateIdempotencyCache.delete(key);
    }
  }
}

function extractHtmlOutline(html: string): {
  totalLines: number;
  totalChars: number;
  title: string | null;
  elementIds: Array<{ id: string; line: number }>;
} {
  const normalized = html.replace(/\r\n/g, "\n");
  const lines = normalized === "" ? [] : normalized.split("\n");
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(normalized);
  const elementIds: Array<{ id: string; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const idRegex = /\bid\s*=\s*["']([^"']+)["']/gi;
    for (const match of lines[i]!.matchAll(idRegex)) {
      if (match[1]) {
        elementIds.push({ id: match[1], line: i + 1 });
      }
    }
  }
  return {
    totalLines: lines.length,
    totalChars: normalized.length,
    title: titleMatch?.[1]?.trim() ?? null,
    elementIds: elementIds.slice(0, 80),
  };
}

function replaceDirectiveRefs(
  content: string,
  refMap: Map<string, NodeDetailDto>,
): string {
  let next = content;
  for (const [ref, created] of refMap.entries()) {
    const token = `$${ref}`;
    if (!next.includes(token)) continue;
    next = next.split(`"${token}"`).join(`"${created.id}"`);
    next = next.split(`'${token}'`).join(`'${created.id}'`);
  }
  return next;
}

const createItemSchema = z.object({
  ref: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional temporary reference key (e.g. "arch") usable as parentRef or "$arch" in embeds.'),
  parentId: z.string().min(1).nullable().optional().describe("Existing parent node ID."),
  parentRef: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Temporary ref of another item in this same call to nest under."),
  type: nodeTypeSchema,
  title: z.string().trim().min(1).max(200),
  icon: z.string().trim().max(64).nullable().optional(),
  content: z.string().optional(),
  properties: nodePropertiesSchema
    .optional()
    .describe("Optional structured Merak node properties (text, select, multi_select, date, url, checkbox)."),
  excalidrawGraph: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional semantic graph object for type='excalidraw' (auto-laid-out on server)."),
  canvasGraph: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional semantic graph object for type='canvas' (auto-laid-out on server)."),
});

export function registerNodeTools(
  server: McpServer,
  services: AppServices,
  ctx: AuthContext,
): void {
  server.registerTool(
    "read_node",
    {
      title: "Read Node (Progressive Modes)",
      description:
        "Read a node with progressive token control: 'meta' (version/sizes only), 'outline' (headings, directives, or denoised diagram elements), 'slice' (by startLine/endLine, sectionHeading, or elementIds), or 'full' (raw unnumbered content in structuredContent; line-numbered text for doc/html). Auto-picks 'outline' for large nodes (>4KB) when mode is omitted.",
      inputSchema: {
        nodeId: z.string().min(1).describe("Target node ID."),
        mode: z
          .enum(["meta", "outline", "slice", "full"])
          .optional()
          .describe("Read granularity. Defaults to 'full' for <=4KB nodes or 'outline' for larger nodes."),
        startLine: z.number().int().min(1).optional().describe("1-based start line for mode='slice'."),
        endLine: z.number().int().min(1).optional().describe("1-based end line for mode='slice'."),
        sectionHeading: z
          .string()
          .min(1)
          .optional()
          .describe("Markdown heading title to slice for doc nodes."),
        elementIds: z
          .array(z.string().min(1))
          .min(1)
          .optional()
          .describe("Specific Excalidraw/Canvas element IDs to inspect in mode='slice'."),
        includeComments: z
          .boolean()
          .optional()
          .describe("When true, include open comment threads attached to this node."),
      },
      outputSchema: readNodeOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ nodeId, mode, startLine, endLine, sectionHeading, elementIds, includeComments }) =>
      runTool(async () => {
        const node = await services.nodes.getNode(ctx, nodeId);
        if (!node) {
          throw new McpNotFoundError(`Node "${nodeId}" not found.`);
        }
        assertSpaceAccess(ctx, node.spaceId, "read_node");

        const hasSliceFilter =
          startLine !== undefined ||
          endLine !== undefined ||
          sectionHeading !== undefined ||
          (elementIds !== undefined && elementIds.length > 0);

        const effectiveMode =
          mode ??
          (hasSliceFilter
            ? "slice"
            : node.content.length <= SMALL_NODE_AUTO_FULL_CHARS
              ? "full"
              : "outline");

        const openComments = includeComments
          ? await services.comments.listThreads(ctx, nodeId, { includeResolved: false })
          : undefined;

        const baseMeta = {
          ...toNodeReceiptSummary(node),
          parentId: node.parentId,
          icon: node.icon,
          hasChildren: node.hasChildren,
          createdAt: node.createdAt,
          createdBy: node.createdBy,
          createdByActor: node.createdByActor,
          updatedBy: node.updatedBy,
          updatedByActor: node.updatedByActor,
          isLocked: node.isLocked,
          appearance: node.appearance,
          properties: node.properties,
          totalChars: node.content.length,
          totalLines:
            node.content === "" ? 0 : node.content.replace(/\r\n/g, "\n").split("\n").length,
          ...(openComments ? { openComments } : {}),
        };

        if (effectiveMode === "meta") {
          return new ToolReceipt({ ...baseMeta, mode: "meta" });
        }

        if (effectiveMode === "outline") {
          let outline: unknown;
          if (node.type === "doc") {
            outline = extractMarkdownOutline(node.content);
          } else if (node.type === "excalidraw") {
            outline = extractExcalidrawOutline(node.content);
          } else if (node.type === "canvas") {
            outline = extractCanvasOutline(node.content);
          } else if (node.type === "html") {
            outline = extractHtmlOutline(node.content);
          } else {
            outline = { note: "Folder node has no text body." };
          }
          const payload = {
            ...baseMeta,
            mode: "outline",
            outline,
            hint: 'Use read_node(mode: "slice", ...) or read_node(mode: "full") to inspect specific sections or lines.',
          };
          return new ToolReceipt(payload);
        }

        if (effectiveMode === "slice") {
          if (node.type === "excalidraw" && elementIds && elementIds.length > 0) {
            const idSet = new Set(elementIds);
            const parsed = JSON.parse(node.content || '{"elements":[]}') as {
              elements?: Array<Record<string, unknown>>;
            };
            const matched = (parsed.elements ?? []).filter((el) => {
              if (!el || el.isDeleted === true) return false;
              const id = typeof el.id === "string" ? el.id : "";
              const containerId = typeof el.containerId === "string" ? el.containerId : "";
              return idSet.has(id) || idSet.has(containerId);
            });
            return new ToolReceipt({ ...baseMeta, mode: "slice", elements: matched });
          }

          if (node.type === "canvas" && elementIds && elementIds.length > 0) {
            const idSet = new Set(elementIds);
            const parsed = jsonCanvasDocumentSchema.parse(
              JSON.parse(node.content || '{"nodes":[],"edges":[]}'),
            );
            const matchedNodes = parsed.nodes.filter((n) => idSet.has(n.id));
            const matchedEdges = parsed.edges.filter(
              (e) => idSet.has(e.fromNode) || idSet.has(e.toNode),
            );
            return new ToolReceipt({
              ...baseMeta,
              mode: "slice",
              nodes: matchedNodes,
              edges: matchedEdges,
            });
          }

          let sliceStart = startLine;
          let sliceEnd = endLine;
          if (node.type === "doc" && sectionHeading) {
            const range = findMarkdownSectionRange(node.content, sectionHeading);
            if (!range) {
              const outline = extractMarkdownOutline(node.content);
              throw new McpNotFoundError(
                `Section "${sectionHeading}" not found. Available headings: ${outline.headings.map((h) => h.heading).join(", ") || "(none)"}`,
              );
            }
            sliceStart = range.startLine;
            sliceEnd = range.endLine;
          }

          const sliced = sliceTextByLines(node.content, sliceStart, sliceEnd);
          return new ToolReceipt({ ...baseMeta, mode: "slice", ...sliced });
        }

        const numbered =
          node.type === "doc" || node.type === "html"
            ? sliceTextByLines(node.content, 1, Number.MAX_SAFE_INTEGER).text
            : node.content;
        const structuredPayload = { ...baseMeta, mode: "full", content: node.content };
        if (numbered === node.content) {
          return new ToolReceipt(structuredPayload);
        }
        return new ToolReceipt(structuredPayload, {
          textPayload: { ...baseMeta, mode: "full", content: numbered },
        });
      }),
  );

  if (isWriteAllowed(ctx)) {
    server.registerTool(
      "create_nodes",
      {
        title: "Create Single or Batch Tree of Nodes",
        description:
          'Create one or more nodes (doc, excalidraw, html, canvas, folder) in a single turn. Supports $ref placeholders for parentRef, ::child{node="$ref"}, ::embed{node="$ref"}, and Canvas nodeId: "$ref", plus idempotencyKey.',
        inputSchema: {
          spaceId: z.string().min(1).describe("Target space ID."),
          items: z
            .array(createItemSchema)
            .min(1)
            .max(30)
            .describe("One or more nodes to create."),
          idempotencyKey: z
            .string()
            .trim()
            .min(1)
            .max(128)
            .optional()
            .describe("Optional idempotency key (10 min TTL) to prevent duplicate creation on retry."),
        },
        outputSchema: createNodesOutputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
        },
      },
      async ({ spaceId, items, idempotencyKey }) =>
        runTool(async () => {
          assertWritePermission(ctx, "create_nodes");
          assertSpaceAccess(ctx, spaceId, "create_nodes");

          pruneIdempotencyCache();
          const cacheKey = idempotencyKey
            ? `${ctx.userId}:${spaceId}:${idempotencyKey}`
            : null;
          if (cacheKey) {
            const cached = batchCreateIdempotencyCache.get(cacheKey);
            if (cached) {
              return new ToolReceipt({ ...cached.receipt, deduplicated: true });
            }
          }

          const refIndex = new Map<string, number>();
          for (let i = 0; i < items.length; i++) {
            const item = items[i]!;
            if (item.ref) {
              if (refIndex.has(item.ref)) {
                throw new McpValidationError(`Duplicate ref "${item.ref}" in items.`);
              }
              refIndex.set(item.ref, i);
            }
            if (item.parentId && item.parentRef) {
              throw new McpValidationError(
                `Item #${i + 1} ("${item.title}") cannot specify both parentId and parentRef.`,
              );
            }
          }

          // Topological sort so parentRef items are always created before their children.
          const inDegree = new Array<number>(items.length).fill(0);
          const childrenOf = new Map<number, number[]>();
          for (let i = 0; i < items.length; i++) {
            const item = items[i]!;
            if (item.parentRef) {
              const pIdx = refIndex.get(item.parentRef);
              if (pIdx === undefined) {
                throw new McpValidationError(
                  `Item #${i + 1} references unknown parentRef "${item.parentRef}".`,
                );
              }
              if (pIdx === i) {
                throw new McpValidationError(`Item "${item.ref}" cannot reference itself as parentRef.`);
              }
              inDegree[i] = 1;
              const list = childrenOf.get(pIdx) ?? [];
              list.push(i);
              childrenOf.set(pIdx, list);
            } else if (item.parentId) {
              await verifyParentNode(services, ctx, spaceId, item.parentId, "create_nodes");
            }
          }

          const order: number[] = [];
          const queue: number[] = [];
          for (let i = 0; i < items.length; i++) {
            if (inDegree[i] === 0) queue.push(i);
          }
          while (queue.length > 0) {
            const idx = queue.shift()!;
            order.push(idx);
            for (const childIdx of childrenOf.get(idx) ?? []) {
              inDegree[childIdx]!--;
              if (inDegree[childIdx] === 0) queue.push(childIdx);
            }
          }
          if (order.length !== items.length) {
            throw new McpValidationError("Cycle detected in parentRef dependencies.");
          }

          const refMap = new Map<string, NodeDetailDto>();
          const createdNodes: NodeDetailDto[] = [];
          const pendingResolution: Array<{ node: NodeDetailDto; rawContent: string }> = [];

          for (const idx of order) {
            const item = items[idx]!;
            const resolvedParentId = item.parentRef
              ? refMap.get(item.parentRef)!.id
              : (item.parentId ?? null);

            let rawContent = item.content ?? "";
            if (item.type === "excalidraw" && item.excalidrawGraph) {
              rawContent = JSON.stringify(
                layoutExcalidrawGraph(item.excalidrawGraph as unknown as ExcalidrawGraphInput),
              );
            } else if (item.type === "canvas" && item.canvasGraph) {
              rawContent = JSON.stringify(
                layoutCanvasGraph(item.canvasGraph as unknown as CanvasGraphInput),
              );
            }

            const resolvedNow = replaceDirectiveRefs(rawContent, refMap);
            const created = await services.nodes.createNode(ctx, {
              spaceId,
              parentId: resolvedParentId,
              type: item.type,
              title: item.title,
              icon: item.icon ?? null,
              content: resolvedNow,
              ...(item.properties !== undefined ? { properties: item.properties } : {}),
            });

            if (item.ref) {
              refMap.set(item.ref, created);
            }
            createdNodes.push(created);

            if (rawContent.includes("$")) {
              pendingResolution.push({ node: created, rawContent });
            }
          }

          // Pass 2: resolve forward $ref placeholders (e.g. a parent doc embedding its newly created child).
          if (refMap.size > 0) {
            for (let i = 0; i < pendingResolution.length; i++) {
              const entry = pendingResolution[i]!;
              const fullyResolved = replaceDirectiveRefs(entry.rawContent, refMap);
              if (fullyResolved !== entry.node.content) {
                const updated = await services.nodes.updateNode(ctx, entry.node.id, {
                  content: fullyResolved,
                  expectedVersion: entry.node.version,
                });
                const idx = createdNodes.findIndex((n) => n.id === updated.id);
                if (idx !== -1) createdNodes[idx] = updated;
              }
            }
          }

          const refs: Record<string, string> = {};
          for (const [ref, node] of refMap.entries()) {
            refs[ref] = node.id;
          }

          const nodeSummaries = await Promise.all(
            createdNodes.map(async (n) => {
              if (n.type !== "doc") {
                return toNodeReceiptSummary(n);
              }
              const diagnostics = await inspectMarkdownContent(services, ctx, n.content);
              return toNodeReceiptSummary(n, {
                contentChars: diagnostics.contentChars,
                ...(diagnostics.linkedMediaIds.length > 0
                  ? { linkedMediaIds: diagnostics.linkedMediaIds }
                  : {}),
                ...(diagnostics.warnings.length > 0 ? { warnings: diagnostics.warnings } : {}),
              });
            }),
          );

          const receipt = {
            createdCount: createdNodes.length,
            nodes: nodeSummaries,
            ...(Object.keys(refs).length > 0 ? { refs } : {}),
          };

          if (cacheKey) {
            batchCreateIdempotencyCache.set(cacheKey, {
              expiresAtMs: Date.now() + IDEMPOTENCY_TTL_MS,
              receipt,
            });
          }

          return new ToolReceipt(receipt);
        }),
    );

    server.registerTool(
      "manage_node",
      {
        title: "Rename, Move, Set Properties, Soft-Delete, or Restore Node",
        description:
          "Perform structural or metadata node operations: rename/icon change, move/reorder (LexoRank via beforeNodeId/afterNodeId), set_properties (merge or delete structured Merak node properties), soft delete (recoverable), restore from trash, or list_trash.",
        inputSchema: {
          action: z
            .enum(["rename", "move", "set_properties", "delete", "restore", "list_trash"])
            .describe("Structural or metadata operation."),
          nodeId: z.string().min(1).optional().describe("Target node ID (required except for list_trash)."),
          spaceId: z.string().min(1).optional().describe("Optional space ID filter for list_trash."),
          title: z.string().trim().min(1).max(200).optional().describe("New title for action='rename'."),
          icon: z.string().trim().max(64).nullable().optional().describe("New icon for action='rename'."),
          properties: z
            .record(z.string().trim().min(1).max(64), nodePropertyValueSchema.nullable())
            .optional()
            .describe("Key-value property updates for action='set_properties'. Pass null for a key to delete it."),
          parentId: z
            .string()
            .min(1)
            .nullable()
            .optional()
            .describe("New parent node ID (or null for root) for action='move'."),
          beforeNodeId: z.string().min(1).optional().describe("Place immediately before this sibling."),
          afterNodeId: z.string().min(1).optional().describe("Place immediately after this sibling."),
          expectedVersion: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Optional optimistic concurrency version for rename or set_properties."),
        },
        outputSchema: manageNodeOutputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
        },
      },
      async ({
        action,
        nodeId,
        spaceId,
        title,
        icon,
        properties,
        parentId,
        beforeNodeId,
        afterNodeId,
        expectedVersion,
      }) =>
        runTool(async () => {
          assertWritePermission(ctx, "manage_node");

          if (action === "list_trash") {
            if (spaceId) assertSpaceAccess(ctx, spaceId, "manage_node");
            const trashed = await services.nodes.listTrash(ctx, spaceId);
            const summary = {
              action: "list_trash",
              count: trashed.length,
              items: trashed.map((n) => ({
                id: n.id,
                spaceId: n.spaceId,
                type: n.type,
                title: n.title,
                deletedAt: n.deletedAt,
              })),
            };
            return new ToolReceipt(summary);
          }

          if (!nodeId) {
            throw new McpValidationError(`"nodeId" is required when action="${action}".`);
          }

          if (action === "restore") {
            const restored = await services.nodes.restoreNode(ctx, nodeId);
            const receipt = { action: "restored", node: toNodeReceiptSummary(restored) };
            return new ToolReceipt(receipt);
          }

          const existing = await services.nodes.getNode(ctx, nodeId);
          if (!existing) {
            throw new McpNotFoundError(`Node "${nodeId}" not found.`);
          }
          assertSpaceAccess(ctx, existing.spaceId, "manage_node");

          if (action === "rename") {
            if (title === undefined && icon === undefined) {
              throw new McpValidationError('Provide "title" and/or "icon" when action="rename".');
            }
            const updated = await services.nodes.updateNode(ctx, nodeId, {
              title,
              icon,
              expectedVersion,
            });
            const receipt = { action: "renamed", node: toNodeReceiptSummary(updated) };
            return new ToolReceipt(receipt);
          }

          if (action === "set_properties") {
            if (!properties || Object.keys(properties).length === 0) {
              throw new McpValidationError(
                'Provide a non-empty "properties" object when action="set_properties".',
              );
            }
            const updated = await services.nodes.updateNode(ctx, nodeId, {
              propertiesPatch: properties,
              expectedVersion,
            });
            const receipt = {
              action: "properties_updated",
              node: toNodeReceiptSummary(updated),
              properties: updated.properties,
            };
            return new ToolReceipt(receipt);
          }

          if (action === "delete") {
            await services.nodes.softDeleteNode(ctx, nodeId);
            const receipt = {
              action: "soft_deleted",
              nodeId,
              spaceId: existing.spaceId,
              recoverable: true,
            };
            return new ToolReceipt(receipt);
          }

          // action === "move"
          const targetParentId = parentId ?? null;
          if (targetParentId === nodeId) {
            throw new McpValidationError(`Cannot move node "${nodeId}" under itself.`);
          }
          if (targetParentId !== null) {
            await verifyParentNode(services, ctx, existing.spaceId, targetParentId, "manage_node");
          }

          const tree = await services.nodes.getTree(ctx, existing.spaceId);
          const existingInTree = findNodeInTree(tree, nodeId);
          if (existingInTree && targetParentId !== null && isDescendantInTree(existingInTree, targetParentId)) {
            throw new McpValidationError(
              `Cannot move node "${nodeId}" under its own descendant "${targetParentId}".`,
            );
          }

          const siblings = getSiblingsForParent(tree, targetParentId, nodeId);
          let sortOrder: string;

          if (afterNodeId && beforeNodeId) {
            const afterNode = siblings.find((item) => item.id === afterNodeId);
            const beforeNode = siblings.find((item) => item.id === beforeNodeId);
            if (!afterNode) {
              throw new McpValidationError(
                `Sibling afterNodeId "${afterNodeId}" was not found under target parent.`,
              );
            }
            if (!beforeNode) {
              throw new McpValidationError(
                `Sibling beforeNodeId "${beforeNodeId}" was not found under target parent.`,
              );
            }
            if (afterNode.sortOrder >= beforeNode.sortOrder) {
              throw new McpValidationError(
                `Invalid sibling bounds: afterNodeId "${afterNodeId}" is not ordered before beforeNodeId "${beforeNodeId}".`,
              );
            }
            sortOrder = rankBetween(afterNode.sortOrder, beforeNode.sortOrder);
          } else if (beforeNodeId) {
            const idx = siblings.findIndex((item) => item.id === beforeNodeId);
            if (idx === -1) {
              throw new McpValidationError(
                `Sibling beforeNodeId "${beforeNodeId}" was not found under target parent.`,
              );
            }
            const prevOrder = idx > 0 ? siblings[idx - 1]!.sortOrder : null;
            sortOrder = prevOrder
              ? rankBetween(prevOrder, siblings[idx]!.sortOrder)
              : rankBefore(siblings[idx]!.sortOrder);
          } else if (afterNodeId) {
            const idx = siblings.findIndex((item) => item.id === afterNodeId);
            if (idx === -1) {
              throw new McpValidationError(
                `Sibling afterNodeId "${afterNodeId}" was not found under target parent.`,
              );
            }
            const prevOrder = siblings[idx]!.sortOrder;
            const nextOrder = idx + 1 < siblings.length ? siblings[idx + 1]!.sortOrder : null;
            sortOrder = nextOrder ? rankBetween(prevOrder, nextOrder) : rankAfter(prevOrder);
          } else {
            const lastOrder = siblings.at(-1)?.sortOrder ?? null;
            sortOrder = rankAfter(lastOrder);
          }

          const moved = await services.nodes.moveNode(ctx, nodeId, {
            parentId: targetParentId,
            sortOrder,
          });
          const receipt = { action: "moved", node: toNodeReceiptSummary(moved) };
          return new ToolReceipt(receipt);
        }),
    );
  }

  const writeAllowed = isWriteAllowed(ctx);
  server.registerTool(
    "node_revisions",
    {
      title: "Inspect, Pin, Diff, or Restore Node Revisions",
      description: writeAllowed
        ? "List revision snapshots (with optional beforeVersion cursor or pinnedOnly filter), inspect or Patience-diff any prior version against current or another version, pin/bookmark milestones, or restore a previous revision."
        : "List revision snapshots and inspect or Patience-diff a prior version against current or another version (read-only).",
      inputSchema: {
        action: writeAllowed
          ? z.enum(["list", "get", "diff", "pin", "restore"])
          : z.enum(["list", "get", "diff"]),
        nodeId: z.string().min(1).describe("Target node ID."),
        revisionId: z.string().min(1).optional().describe("Specific revision ID (rev_...)."),
        version: z.number().int().positive().optional().describe("Specific version number."),
        compareToVersion: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Optional target version number for action='diff' (defaults to current node content)."),
        beforeVersion: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Optional keyset cursor for action='list' (return versions strictly older than this)."),
        pinnedOnly: z
          .boolean()
          .optional()
          .describe("When true for action='list', return only pinned/bookmarked revisions."),
        isPinned: z
          .boolean()
          .optional()
          .describe("Whether to pin/bookmark the revision when action='pin' (defaults to true)."),
        pinLabel: z
          .string()
          .trim()
          .max(120)
          .nullable()
          .optional()
          .describe("Optional milestone label for action='pin'."),
        limit: z.number().int().min(1).max(50).optional().describe("Maximum revisions to list."),
      },
      outputSchema: nodeRevisionsOutputSchema,
      annotations: {
        readOnlyHint: !writeAllowed,
        destructiveHint: false,
      },
    },
    async ({
      action,
      nodeId,
      revisionId,
      version,
      compareToVersion,
      beforeVersion,
      pinnedOnly,
      isPinned,
      pinLabel,
      limit,
    }) =>
      runTool(async () => {
        const node = await services.nodes.getNode(ctx, nodeId);
        if (!node) {
          throw new McpNotFoundError(`Node "${nodeId}" not found.`);
        }
        assertSpaceAccess(ctx, node.spaceId, "node_revisions");

        if (action === "list") {
          const revisions = await services.nodes.listRevisions(ctx, nodeId, {
            limit: limit ?? 20,
            beforeVersion,
            pinnedOnly,
          });
          const payload = { action: "list", nodeId, currentVersion: node.version, revisions };
          return new ToolReceipt(payload);
        }

        const key = revisionId ?? version;
        if (key === undefined) {
          throw new McpValidationError(
            `Provide either "revisionId" or "version" when action="${action}".`,
          );
        }

        const actionName: string = action;
        if (actionName === "pin") {
          if (!writeAllowed) {
            throw new McpScopeError('Pinning a revision requires "write" permission.');
          }
          const updated = await services.nodes.updateRevision(ctx, nodeId, key, {
            isPinned: isPinned ?? true,
            pinLabel,
          });
          return new ToolReceipt({
            action: "pinned",
            nodeId,
            revision: updated,
          });
        }

        if (actionName === "restore") {
          if (!writeAllowed) {
            throw new McpScopeError('Restoring a revision requires "write" permission.');
          }
          const restored = await services.nodes.restoreRevision(ctx, nodeId, key);
          const receipt = {
            action: "restored",
            restoredFrom: key,
            node: toNodeReceiptSummary(restored),
          };
          return new ToolReceipt(receipt);
        }

        const rev = await services.nodes.getRevision(ctx, nodeId, key);
        if (!rev) {
          throw new McpNotFoundError(`Revision "${String(key)}" not found for node "${nodeId}".`);
        }

        if (actionName === "diff") {
          let targetContent = node.content;
          let targetVersion = node.version;
          if (compareToVersion !== undefined && compareToVersion !== node.version) {
            const targetRev = await services.nodes.getRevision(ctx, nodeId, compareToVersion);
            if (!targetRev) {
              throw new McpNotFoundError(
                `Target revision v${compareToVersion} not found for node "${nodeId}".`,
              );
            }
            targetContent = targetRev.content;
            targetVersion = targetRev.version;
          }
          const result = computeTextDiff(rev.content, targetContent);
          const payload = {
            action: "diff",
            nodeId,
            fromVersion: rev.version,
            toVersion: targetVersion,
            additions: result.additions,
            deletions: result.deletions,
            coarse: result.coarse,
            diff: result.unified,
          };
          return new ToolReceipt(payload);
        }

        return new ToolReceipt({ action: "get", revision: rev });
      }),
  );
}

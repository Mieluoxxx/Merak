import {
  nodeTypeSchema,
  spaceVisibilitySchema,
  type NodeTreeItemDto,
} from "@merak/shared";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppServices, AuthContext } from "../../services/types.js";
import { McpNotFoundError, McpValidationError, ToolReceipt, runTool } from "../errors.js";
import { buildAuthoringGuide } from "../resources.js";
import {
  assertSpaceAccess,
  assertWritePermission,
  filterSpacesByScope,
  isSpaceAllowed,
  isWriteAllowed,
} from "../scopes.js";
import {
  getAuthoringGuideOutputSchema,
  getWorkspaceOutputSchema,
  manageSpaceOutputSchema,
  searchWorkspaceOutputSchema,
} from "./output-schemas.js";
import { findNodeInTree } from "./shared.js";

function pruneTreeDepth(
  nodes: NodeTreeItemDto[],
  maxDepth: number | undefined,
  depth = 1,
): NodeTreeItemDto[] {
  return nodes.map((node) => ({
    ...node,
    children:
      maxDepth !== undefined && depth >= maxDepth
        ? []
        : pruneTreeDepth(node.children, maxDepth, depth + 1),
  }));
}

function formatCompactTree(
  nodes: NodeTreeItemDto[],
  commentCounts: Map<string, number>,
  maxDepth?: number,
  depth = 0,
): string[] {
  const lines: string[] = [];
  const indent = "  ".repeat(depth + 1);
  for (const node of nodes) {
    const openComments = commentCounts.get(node.id) ?? 0;
    const lockedTag = node.isLocked ? " [locked]" : "";
    const commentTag = openComments > 0 ? `, ${openComments} comments` : "";
    const childHint =
      maxDepth !== undefined && depth + 1 >= maxDepth && node.children.length > 0
        ? `, +${node.children.length} children`
        : "";
    lines.push(
      `${indent}${node.id} [${node.type}] ${node.title}${lockedTag} (v${node.version}${commentTag}${childHint})`,
    );
    if (node.children.length > 0 && (maxDepth === undefined || depth + 1 < maxDepth)) {
      lines.push(...formatCompactTree(node.children, commentCounts, maxDepth, depth + 1));
    }
  }
  return lines;
}

function collectRecentNodes(
  nodes: NodeTreeItemDto[],
  limit: number,
): Array<{ id: string; spaceId: string; type: string; title: string; version: number; updatedAt: string }> {
  const flat: Array<{
    id: string;
    spaceId: string;
    type: string;
    title: string;
    version: number;
    updatedAt: string;
  }> = [];
  const walk = (list: NodeTreeItemDto[]) => {
    for (const item of list) {
      flat.push({
        id: item.id,
        spaceId: item.spaceId,
        type: item.type,
        title: item.title,
        version: item.version,
        updatedAt: item.updatedAt,
      });
      if (item.children.length > 0) walk(item.children);
    }
  };
  walk(nodes);
  flat.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return flat.slice(0, limit);
}

export function registerWorkspaceTools(
  server: McpServer,
  services: AppServices,
  ctx: AuthContext,
): void {
  server.registerTool(
    "get_workspace",
    {
      title: "Get Workspace Spaces & Node Tree",
      description:
        "Discover accessible spaces and optionally retrieve a space or subtree. Defaults to format='compact' (returns compactSpaces or compactTree text to save tokens). Pass format='json' for structured spaces/tree/openCommentCounts fields.",
      inputSchema: {
        spaceId: z
          .string()
          .min(1)
          .optional()
          .describe("Target space ID to expand its tree. Omit to list accessible spaces."),
        rootNodeId: z
          .string()
          .min(1)
          .optional()
          .describe("Optional root node ID to restrict tree expansion to a subtree."),
        maxDepth: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe("Maximum tree depth to return (1-10)."),
        visibility: spaceVisibilitySchema
          .optional()
          .describe('Optional filter by project visibility ("shared" or "private").'),
        format: z
          .enum(["compact", "json"])
          .optional()
          .describe('Output format: "compact" (default, minimal tokens) or "json".'),
        includeRecent: z
          .number()
          .int()
          .min(0)
          .max(20)
          .optional()
          .describe("Include N most recently updated nodes from the target space (0-20)."),
      },
      outputSchema: getWorkspaceOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ spaceId, rootNodeId, maxDepth, visibility, format, includeRecent }) =>
      runTool(async () => {
        const mode = format ?? "compact";
        let resolvedSpaceId = spaceId;

        if (rootNodeId && !resolvedSpaceId) {
          const rootNode = await services.nodes.getNode(ctx, rootNodeId);
          if (!rootNode) {
            throw new McpNotFoundError(`Root node "${rootNodeId}" not found.`);
          }
          resolvedSpaceId = rootNode.spaceId;
        }

        if (resolvedSpaceId) {
          assertSpaceAccess(ctx, resolvedSpaceId, "get_workspace");
          const space = await services.spaces.getSpace(ctx, resolvedSpaceId);
          if (!space) {
            throw new McpNotFoundError(`Space "${resolvedSpaceId}" not found.`);
          }

          const fullTree = await services.nodes.getTree(ctx, resolvedSpaceId);
          let targetNodes = fullTree;
          if (rootNodeId) {
            const sub = findNodeInTree(fullTree, rootNodeId);
            if (!sub) {
              throw new McpNotFoundError(
                `Root node "${rootNodeId}" not found in space "${resolvedSpaceId}".`,
              );
            }
            targetNodes = [sub];
          }

          const commentCounts = await services.comments.getOpenCountsBySpace(ctx, resolvedSpaceId);
          const recent =
            includeRecent && includeRecent > 0
              ? collectRecentNodes(targetNodes, includeRecent)
              : undefined;

          if (mode === "json") {
            return new ToolReceipt({
              format: "json",
              space,
              tree: pruneTreeDepth(targetNodes, maxDepth),
              openCommentCounts: Object.fromEntries(commentCounts),
              ...(recent ? { recent } : {}),
            });
          }

          const lines = [
            `${space.id} "${space.name}" (${space.visibility}, role: ${space.myRole}, members: ${space.memberCount})`,
            ...formatCompactTree(targetNodes, commentCounts, maxDepth),
          ];
          return new ToolReceipt({
            format: "compact",
            compactTree: lines.join("\n"),
            ...(recent ? { recent } : {}),
          });
        }

        const allSpaces = await services.spaces.listSpaces(ctx, visibility);
        const spaces = filterSpacesByScope(ctx, allSpaces);

        if (mode === "json") {
          return new ToolReceipt({ format: "json", spaces });
        }

        const compactSpaces = spaces
          .map(
            (s) =>
              `${s.id} "${s.name}" (${s.visibility}${s.description ? ` — ${s.description}` : ""})`,
          )
          .join("\n");
        return new ToolReceipt({
          format: "compact",
          compactSpaces: compactSpaces || "(no accessible spaces)",
          hint: "Pass spaceId (and format: 'json' for structured tree/spaces) to inspect a project.",
        });
      }),
  );

  server.registerTool(
    "search_workspace",
    {
      title: "Search Workspace",
      description:
        "Full-text search (supports Chinese & English substrings) across node titles, structured properties (tags/status/category/etc.), docs, Excalidraw text, HTML artifacts, and Canvas nodes. Returns nodeId, path, version, updatedAt, and snippet.",
      inputSchema: {
        query: z.string().trim().min(1).describe("Search query (supports Chinese & English keywords)."),
        spaceId: z.string().min(1).optional().describe("Optional space ID filter."),
        types: z
          .array(nodeTypeSchema)
          .min(1)
          .optional()
          .describe('Optional filter by node types (e.g. ["doc", "excalidraw"]).'),
        limit: z.number().int().min(1).max(100).optional().describe("Maximum results (1-100)."),
      },
      outputSchema: searchWorkspaceOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ query, spaceId, types, limit }) =>
      runTool(async () => {
        if (spaceId) {
          assertSpaceAccess(ctx, spaceId, "search_workspace");
        }
        const rawResults = await services.search.search(ctx, query, { spaceId, types, limit });
        const results = rawResults.filter((item) => isSpaceAllowed(ctx, item.spaceId));
        return new ToolReceipt({ query, count: results.length, results });
      }),
  );

  if (isWriteAllowed(ctx)) {
    server.registerTool(
      "manage_space",
      {
        title: "Manage Space",
        description:
          "Create, update, or delete a workspace project/space. Deleting a space requires confirmName matching the exact space name.",
        inputSchema: {
          action: z.enum(["create", "update", "delete"]).describe("Operation to perform."),
          spaceId: z.string().min(1).optional().describe("Target space ID (required for update/delete)."),
          visibility: spaceVisibilitySchema.optional().describe('Space visibility: "shared" or "private".'),
          name: z.string().trim().min(1).max(120).optional().describe("Space name (required for create)."),
          slug: z
            .string()
            .trim()
            .min(1)
            .max(80)
            .optional()
            .describe("Optional lowercase hyphenated slug."),
          icon: z.string().trim().max(64).nullable().optional().describe("Optional emoji or icon."),
          description: z.string().trim().max(500).nullable().optional().describe("Optional description."),
          confirmName: z
            .string()
            .optional()
            .describe("Required when action='delete': must match the space name exactly."),
        },
        outputSchema: manageSpaceOutputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
        },
      },
      async ({ action, spaceId, visibility, name, slug, icon, description, confirmName }) =>
        runTool(async () => {
          assertWritePermission(ctx, "manage_space");

          if (action === "create") {
            if (!name) {
              throw new McpValidationError('"name" is required when action="create".');
            }
            const space = await services.spaces.createSpace(ctx, {
              visibility: visibility ?? "private",
              name,
              slug,
              icon,
              description,
            });
            return new ToolReceipt({ action: "created", space });
          }

          if (!spaceId) {
            throw new McpValidationError(`"spaceId" is required when action="${action}".`);
          }
          assertSpaceAccess(ctx, spaceId, "manage_space");

          if (action === "update") {
            const space = await services.spaces.updateSpace(ctx, spaceId, {
              visibility,
              name,
              icon,
              description,
            });
            return new ToolReceipt({ action: "updated", space });
          }

          const existing = await services.spaces.getSpace(ctx, spaceId);
          if (!existing) {
            throw new McpNotFoundError(`Space "${spaceId}" not found.`);
          }
          if (confirmName !== existing.name) {
            throw new McpValidationError(
              `Deletion aborted: confirmName must match space name "${existing.name}" exactly.`,
            );
          }
          await services.spaces.deleteSpace(ctx, spaceId);
          return new ToolReceipt({ action: "deleted", spaceId, name: existing.name });
        }),
    );
  }

  server.registerTool(
    "get_authoring_guide",
    {
      title: "Get Merak Authoring Guide & UI SDK",
      description:
        "Fetch concise syntax and best practices for a specific Merak asset type (markdown, html_sdk, excalidraw, canvas, or all).",
      inputSchema: {
        topic: z
          .enum(["markdown", "html_sdk", "excalidraw", "canvas", "all"])
          .optional()
          .describe('Topic to retrieve (defaults to "all").'),
      },
      outputSchema: getAuthoringGuideOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ topic }) =>
      runTool(async () => {
        const guide = buildAuthoringGuide(topic ?? "all");
        return new ToolReceipt(guide);
      }),
  );
}

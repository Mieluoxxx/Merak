import {
  computeCanvasImageSize,
  formatChildDirective,
  formatColumnsDirective,
  formatEmbedDirective,
  formatEquationBlock,
  formatImageMarkdown,
  jsonCanvasDocumentSchema,
  layoutCanvasGraph,
  layoutExcalidrawGraph,
  normalizeExcalidrawDocument,
  patchCanvasDocument,
  patchExcalidrawDocument,
  type CanvasEdge,
  type CanvasGraphInput,
  type CanvasNode,
  type CanvasPatchOp,
  type ExcalidrawGraphInput,
  type ExcalidrawPatchOp,
  type TextEditOp,
} from "@merak/shared";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppServices, AuthContext } from "../../services/types.js";
import { UI_SDK_MANIFEST } from "@merak/ui/artifact";
import {
  McpNotFoundError,
  McpValidationError,
  ToolReceipt,
  runTool,
} from "../errors.js";
import {
  assertSpaceAccess,
  assertWritePermission,
  isToolGroupAllowed,
  isWriteAllowed,
} from "../scopes.js";
import {
  editCanvasOutputSchema,
  editDocOutputSchema,
  editExcalidrawOutputSchema,
  patchHtmlArtifactOutputSchema,
  publishHtmlArtifactOutputSchema,
} from "./output-schemas.js";
import {
  detectExcalidrawWarnings,
  detectHtmlWarnings,
  inspectMarkdownContent,
  parseJsonDocument,
  toNodeReceiptSummary,
  upsertTypedNode,
} from "./shared.js";

const docBlockSpecSchema = z.discriminatedUnion("blockType", [
  z.object({
    blockType: z.literal("columns"),
    columns: z
      .array(
        z.object({
          width: z.number().positive().optional(),
          markdown: z.string(),
        }),
      )
      .min(1)
      .max(6),
  }),
  z.object({
    blockType: z.literal("image"),
    mediaId: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    caption: z.string().optional(),
    width: z.number().int().positive().optional(),
    align: z.enum(["left", "center", "right"]).optional(),
  }),
  z.object({
    blockType: z.literal("embed"),
    targetNodeId: z.string().min(1),
    height: z.number().int().min(160).max(1200).optional(),
  }),
  z.object({
    blockType: z.literal("child"),
    targetNodeId: z.string().min(1),
  }),
  z.object({
    blockType: z.literal("equation"),
    latex: z.string().min(1),
  }),
]);

const docEditOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("replace_text"),
    find: z.string().min(1),
    replace: z.string(),
    replaceAll: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("replace_lines"),
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    content: z.string(),
  }),
  z.object({
    op: z.literal("replace_section"),
    heading: z.string().min(1),
    content: z.string(),
    keepHeading: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("insert_section"),
    anchorHeading: z.string().min(1).optional(),
    position: z.enum(["before", "after", "end"]).optional(),
    heading: z.string().min(1),
    level: z.number().int().min(1).max(6).optional(),
    content: z.string(),
  }),
  z.object({
    op: z.literal("insert_block"),
    block: docBlockSpecSchema,
    position: z.enum(["end", "start", "after_heading", "after_line"]).optional(),
    anchorHeading: z.string().min(1).optional(),
    afterLine: z.number().int().min(1).optional(),
  }),
  z.object({
    op: z.literal("append"),
    content: z.string(),
  }),
  z.object({
    op: z.literal("prepend"),
    content: z.string(),
  }),
  z.object({
    op: z.literal("replace_all"),
    content: z.string(),
  }),
]);

const htmlEditOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("replace_text"),
    find: z.string().min(1),
    replace: z.string(),
    replaceAll: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("replace_lines"),
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    content: z.string(),
  }),
  z.object({
    op: z.literal("append"),
    content: z.string(),
  }),
  z.object({
    op: z.literal("prepend"),
    content: z.string(),
  }),
]);

export function registerEditorTools(
  server: McpServer,
  services: AppServices,
  ctx: AuthContext,
): void {
  if (!isWriteAllowed(ctx)) return;

  if (isToolGroupAllowed(ctx, "docs")) {
    server.registerTool(
      "edit_doc",
      {
        title: "Edit Markdown Document (Batch / Surgical)",
        description:
          "Apply one or more atomic edits to a Markdown doc: replace_text, replace_lines, replace_section, insert_section, insert_block (columns/image/embed/child/equation), append, prepend, or replace_all. Returns a compact receipt.",
        inputSchema: {
          nodeId: z.string().min(1).describe("Target Markdown doc node ID."),
          expectedVersion: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Optimistic concurrency version from read_node."),
          title: z.string().trim().min(1).max(200).optional().describe("Optional updated title."),
          icon: z.string().trim().max(64).nullable().optional().describe("Optional updated icon."),
          summary: z.string().trim().max(200).optional().describe("Optional revision summary."),
          edits: z
            .array(docEditOpSchema)
            .min(1)
            .max(30)
            .describe("Ordered list of atomic edit operations."),
        },
        outputSchema: editDocOutputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
        },
      },
      async ({ nodeId, expectedVersion, title, icon, summary, edits }) =>
        runTool(async () => {
          assertWritePermission(ctx, "edit_doc");
          const existing = await services.nodes.getNode(ctx, nodeId);
          if (!existing) {
            throw new McpNotFoundError(`Node "${nodeId}" not found.`);
          }
          assertSpaceAccess(ctx, existing.spaceId, "edit_doc");
          if (existing.type !== "doc") {
            throw new McpValidationError(
              `Node "${nodeId}" has type "${existing.type}", expected "doc".`,
            );
          }

          const resolvedOps: TextEditOp[] = [];
          for (const edit of edits) {
            if (edit.op !== "insert_block") {
              resolvedOps.push(edit);
              continue;
            }

            let formattedBlock = "";
            const block = edit.block;
            switch (block.blockType) {
              case "columns":
                formattedBlock = formatColumnsDirective(block.columns);
                break;
              case "equation":
                formattedBlock = formatEquationBlock(block.latex);
                break;
              case "image": {
                let url = block.url?.trim() ?? "";
                if (block.mediaId) {
                  const meta = await services.media.getMediaMeta(ctx, block.mediaId);
                  if (!meta) {
                    throw new McpNotFoundError(`Media "${block.mediaId}" not found.`);
                  }
                  url = meta.url;
                }
                if (!url) {
                  throw new McpValidationError(
                    'insert_block(image) requires either "mediaId" or "url".',
                  );
                }
                formattedBlock = formatImageMarkdown({
                  url,
                  caption: block.caption,
                  previewWidth: block.width,
                  textAlignment: block.align,
                });
                break;
              }
              case "embed": {
                const target = await services.nodes.getNode(ctx, block.targetNodeId);
                if (!target) {
                  throw new McpNotFoundError(`Embedded target node "${block.targetNodeId}" not found.`);
                }
                assertSpaceAccess(ctx, target.spaceId, "edit_doc");
                formattedBlock = formatEmbedDirective({
                  nodeId: target.id,
                  height: block.height,
                });
                break;
              }
              case "child": {
                const target = await services.nodes.getNode(ctx, block.targetNodeId);
                if (!target) {
                  throw new McpNotFoundError(`Child target node "${block.targetNodeId}" not found.`);
                }
                assertSpaceAccess(ctx, target.spaceId, "edit_doc");
                formattedBlock = formatChildDirective({
                  nodeId: target.id,
                  nodeType: target.type,
                  title: target.title,
                });
                break;
              }
            }

            const pos = edit.position ?? "end";
            if (pos === "start") {
              resolvedOps.push({ op: "prepend", content: formattedBlock });
            } else if (pos === "end") {
              resolvedOps.push({ op: "append", content: formattedBlock });
            } else if (pos === "after_heading") {
              if (!edit.anchorHeading) {
                throw new McpValidationError(
                  'insert_block(position: "after_heading") requires "anchorHeading".',
                );
              }
              resolvedOps.push({
                op: "insert_in_section",
                heading: edit.anchorHeading,
                position: "start",
                content: formattedBlock,
              });
            } else if (pos === "after_line") {
              if (!edit.afterLine) {
                throw new McpValidationError(
                  'insert_block(position: "after_line") requires "afterLine".',
                );
              }
              // Replace target line with itself + blank line + formattedBlock.
              const lines = existing.content.replace(/\r\n/g, "\n").split("\n");
              const lineContent = lines[edit.afterLine - 1];
              if (lineContent === undefined) {
                throw new McpValidationError(
                  `afterLine ${edit.afterLine} is out of bounds (1..${lines.length}).`,
                );
              }
              resolvedOps.push({
                op: "replace_lines",
                startLine: edit.afterLine,
                endLine: edit.afterLine,
                content: `${lineContent}\n\n${formattedBlock}`,
              });
            }
          }

          const updated = await services.nodes.applyTextEdits(ctx, nodeId, {
            edits: resolvedOps,
            title,
            icon,
            expectedVersion,
            allowedTypes: ["doc"],
            summary: summary ?? `edit_doc (${edits.length} ops)`,
          });

          const diagnostics = await inspectMarkdownContent(services, ctx, updated.content);
          const receipt = toNodeReceiptSummary(updated, {
            appliedEdits: edits.length,
            totalChars: updated.content.length,
            totalLines:
              updated.content === "" ? 0 : updated.content.replace(/\r\n/g, "\n").split("\n").length,
            ...(diagnostics.linkedMediaIds.length > 0
              ? { linkedMediaIds: diagnostics.linkedMediaIds }
              : {}),
            ...(diagnostics.warnings.length > 0 ? { warnings: diagnostics.warnings } : {}),
          });
          return new ToolReceipt(receipt);
        }),
    );
  }

  if (isToolGroupAllowed(ctx, "html")) {
    server.registerTool(
      "publish_html_artifact",
      {
        title: "Publish HTML Artifact",
        description:
          "Create or replace a self-contained HTML Artifact node. Returns a compact receipt (previewUrl + warnings) without echoing full HTML back.",
        inputSchema: {
          nodeId: z.string().min(1).optional().describe("Existing HTML node ID to replace."),
          spaceId: z.string().min(1).optional().describe("Target space ID when creating."),
          parentId: z.string().min(1).nullable().optional().describe("Optional parent node ID."),
          title: z.string().trim().min(1).max(200).optional(),
          icon: z.string().trim().max(64).nullable().optional(),
          html: z.string().min(1).describe("Self-contained HTML document."),
          expectedVersion: z.number().int().positive().optional(),
        },
        outputSchema: publishHtmlArtifactOutputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
        },
      },
      async ({ nodeId, spaceId, parentId, title, icon, html, expectedVersion }) =>
        runTool(async () => {
          assertWritePermission(ctx, "publish_html_artifact");
          const warnings = detectHtmlWarnings(html);
          const node = await upsertTypedNode(
            services,
            ctx,
            "publish_html_artifact",
            "html",
            { nodeId, spaceId, parentId, title, icon, expectedVersion },
            html,
          );

          const receipt = toNodeReceiptSummary(node, {
            totalChars: node.content.length,
            uiSdkAssets: UI_SDK_MANIFEST.artifactRuntime.endpoints,
            warnings,
          });
          return new ToolReceipt(receipt);
        }),
    );

    server.registerTool(
      "patch_html_artifact",
      {
        title: "Patch HTML Artifact (Incremental)",
        description:
          "Apply targeted replace_text / replace_lines / append / prepend edits to an existing HTML Artifact without rewriting the entire file.",
        inputSchema: {
          nodeId: z.string().min(1).describe("Target HTML artifact node ID."),
          expectedVersion: z.number().int().positive().optional(),
          title: z.string().trim().min(1).max(200).optional(),
          icon: z.string().trim().max(64).nullable().optional(),
          summary: z.string().trim().max(200).optional(),
          edits: z.array(htmlEditOpSchema).min(1).max(30),
        },
        outputSchema: patchHtmlArtifactOutputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
        },
      },
      async ({ nodeId, expectedVersion, title, icon, summary, edits }) =>
        runTool(async () => {
          assertWritePermission(ctx, "patch_html_artifact");
          const updated = await services.nodes.applyTextEdits(ctx, nodeId, {
            edits,
            title,
            icon,
            expectedVersion,
            allowedTypes: ["html"],
            summary: summary ?? `patch_html_artifact (${edits.length} ops)`,
          });
          const warnings = detectHtmlWarnings(updated.content);
          const receipt = toNodeReceiptSummary(updated, {
            appliedEdits: edits.length,
            totalChars: updated.content.length,
            warnings,
          });
          return new ToolReceipt(receipt);
        }),
    );
  }

  if (isToolGroupAllowed(ctx, "diagrams")) {
    server.registerTool(
      "edit_excalidraw",
      {
        title: "Create, Auto-Layout, or Patch Excalidraw Diagram",
        description:
          "Manage Excalidraw diagrams in 3 modes: 'layout_graph' (server computes non-overlapping boxes & arrows from semantic nodes/edges), 'patch' (incremental add/update/move/delete/connect by element ID), or 'replace' (raw Excalidraw JSON).",
        inputSchema: {
          nodeId: z.string().min(1).optional().describe("Existing Excalidraw node ID (required for mode='patch')."),
          spaceId: z.string().min(1).optional().describe("Target space ID when creating."),
          parentId: z.string().min(1).nullable().optional(),
          title: z.string().trim().min(1).max(200).optional(),
          icon: z.string().trim().max(64).nullable().optional(),
          expectedVersion: z.number().int().positive().optional(),
          mode: z
            .enum(["layout_graph", "patch", "replace"])
            .describe("Operation mode."),
          graph: z
            .object({
              direction: z.enum(["LR", "TB"]).optional(),
              groups: z
                .array(
                  z.object({
                    id: z.string().min(1),
                    label: z.string().min(1),
                    color: z.enum(["blue", "green", "yellow", "purple", "red", "gray"]).optional(),
                  }),
                )
                .optional(),
              nodes: z
                .array(
                  z.object({
                    id: z.string().min(1),
                    label: z.string().min(1),
                    shape: z.enum(["rectangle", "diamond", "ellipse"]).optional(),
                    color: z.enum(["blue", "green", "yellow", "purple", "red", "gray"]).optional(),
                    group: z.string().optional(),
                  }),
                )
                .min(1),
              edges: z
                .array(
                  z.object({
                    id: z.string().optional(),
                    from: z.string().min(1),
                    to: z.string().min(1),
                    label: z.string().optional(),
                    style: z.enum(["solid", "dashed", "dotted"]).optional(),
                  }),
                )
                .default([]),
            })
            .optional()
            .describe("Required when mode='layout_graph'."),
          ops: z
            .array(z.record(z.string(), z.unknown()))
            .min(1)
            .optional()
            .describe("Required when mode='patch': array of { op: 'add'|'update'|'move'|'delete'|'connect', ... }."),
          document: z
            .union([z.string(), z.record(z.string(), z.unknown())])
            .optional()
            .describe("Required when mode='replace'."),
        },
        outputSchema: editExcalidrawOutputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
        },
      },
      async ({ nodeId, spaceId, parentId, title, icon, expectedVersion, mode, graph, ops, document }) =>
        runTool(async () => {
          assertWritePermission(ctx, "edit_excalidraw");
          let normalized;

          if (mode === "layout_graph") {
            if (!graph) {
              throw new McpValidationError('"graph" is required when mode="layout_graph".');
            }
            normalized = layoutExcalidrawGraph(graph as ExcalidrawGraphInput);
          } else if (mode === "patch") {
            if (!nodeId) {
              throw new McpValidationError('"nodeId" is required when mode="patch".');
            }
            if (!ops || ops.length === 0) {
              throw new McpValidationError('"ops" is required when mode="patch".');
            }
            const existing = await services.nodes.getNode(ctx, nodeId);
            if (!existing) {
              throw new McpNotFoundError(`Node "${nodeId}" not found.`);
            }
            assertSpaceAccess(ctx, existing.spaceId, "edit_excalidraw");
            if (existing.type !== "excalidraw") {
              throw new McpValidationError(`Node "${nodeId}" has type "${existing.type}", expected "excalidraw".`);
            }
            if (expectedVersion !== undefined && existing.version !== expectedVersion) {
              // Let updateNode throw the structured ConflictError, or throw early with full details.
              normalized = patchExcalidrawDocument(existing.content, ops as unknown as ExcalidrawPatchOp[]);
            } else {
              normalized = patchExcalidrawDocument(existing.content, ops as unknown as ExcalidrawPatchOp[]);
            }
          } else {
            if (document === undefined) {
              throw new McpValidationError('"document" is required when mode="replace".');
            }
            const rawDoc = parseJsonDocument(document, "Excalidraw document");
            normalized = normalizeExcalidrawDocument(rawDoc);
          }

          const warnings = detectExcalidrawWarnings(normalized.files);
          const node = await upsertTypedNode(
            services,
            ctx,
            "edit_excalidraw",
            "excalidraw",
            { nodeId, spaceId, parentId, title, icon, expectedVersion },
            JSON.stringify(normalized),
          );

          const receipt = toNodeReceiptSummary(node, {
            mode,
            elementCount: normalized.elements.length,
            warnings,
          });
          return new ToolReceipt(receipt);
        }),
    );

    server.registerTool(
      "edit_canvas",
      {
        title: "Create, Auto-Layout, or Patch JSON Canvas",
        description:
          "Manage JSON Canvas 1.0 boards in 3 modes: 'layout_graph', 'patch' (add/update/delete nodes & edges), or 'replace'. Automatically looks up Media Gallery dimensions when mediaId is given and verifies referenced workspace nodeIds.",
        inputSchema: {
          nodeId: z.string().min(1).optional().describe("Existing Canvas node ID (required for mode='patch')."),
          spaceId: z.string().min(1).optional().describe("Target space ID when creating."),
          parentId: z.string().min(1).nullable().optional(),
          title: z.string().trim().min(1).max(200).optional(),
          icon: z.string().trim().max(64).nullable().optional(),
          expectedVersion: z.number().int().positive().optional(),
          mode: z.enum(["layout_graph", "patch", "replace"]),
          graph: z
            .object({
              direction: z.enum(["LR", "TB"]).optional(),
              groups: z
                .array(
                  z.object({
                    id: z.string().min(1),
                    label: z.string().min(1),
                    color: z.enum(["blue", "green", "yellow", "purple", "red", "gray"]).optional(),
                  }),
                )
                .optional(),
              nodes: z
                .array(
                  z.object({
                    id: z.string().min(1),
                    type: z.enum(["text", "file", "link"]),
                    text: z.string().optional(),
                    file: z.string().optional(),
                    nodeId: z.string().optional(),
                    mediaId: z.string().optional(),
                    url: z.string().optional(),
                    color: z.enum(["blue", "green", "yellow", "purple", "red", "gray"]).optional(),
                    group: z.string().optional(),
                    width: z.number().positive().optional(),
                    height: z.number().positive().optional(),
                  }),
                )
                .min(1),
              edges: z
                .array(
                  z.object({
                    id: z.string().optional(),
                    from: z.string().min(1),
                    to: z.string().min(1),
                    label: z.string().optional(),
                    color: z.enum(["blue", "green", "yellow", "purple", "red", "gray"]).optional(),
                  }),
                )
                .default([]),
            })
            .optional(),
          ops: z
            .array(z.record(z.string(), z.unknown()))
            .min(1)
            .optional()
            .describe("Patch ops: add_node, update_node, delete_node, add_edge, update_edge, delete_edge."),
          document: z
            .union([z.string(), z.record(z.string(), z.unknown())])
            .optional(),
        },
        outputSchema: editCanvasOutputSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
        },
      },
      async ({ nodeId, spaceId, parentId, title, icon, expectedVersion, mode, graph, ops, document }) =>
        runTool(async () => {
          assertWritePermission(ctx, "edit_canvas");

          const enrichFileNode = async (rawNode: Record<string, unknown>) => {
            if (rawNode.type !== "file") return;
            if (typeof rawNode.mediaId === "string" && rawNode.mediaId.trim()) {
              const meta = await services.media.getMediaMeta(ctx, rawNode.mediaId.trim());
              if (!meta) {
                throw new McpValidationError(`Referenced mediaId "${rawNode.mediaId}" does not exist.`);
              }
              if (!rawNode.file) rawNode.file = meta.url;
              if ((rawNode.width === undefined || rawNode.height === undefined) && meta.width && meta.height) {
                const scaled = computeCanvasImageSize(meta.width, meta.height);
                if (rawNode.width === undefined) rawNode.width = scaled.width;
                if (rawNode.height === undefined) rawNode.height = scaled.height;
              }
            }
            if (typeof rawNode.nodeId === "string" && rawNode.nodeId.trim()) {
              const refNode = await services.nodes.getNode(ctx, rawNode.nodeId.trim());
              if (!refNode) {
                throw new McpValidationError(`Referenced workspace nodeId "${rawNode.nodeId}" does not exist.`);
              }
              assertSpaceAccess(ctx, refNode.spaceId, "edit_canvas");
              if (!rawNode.file) rawNode.file = refNode.title;
            }
          };

          let parsed;
          if (mode === "layout_graph") {
            if (!graph) {
              throw new McpValidationError('"graph" is required when mode="layout_graph".');
            }
            const clonedNodes = graph.nodes.map((n) => ({ ...n })) as Array<Record<string, unknown>>;
            for (const n of clonedNodes) {
              await enrichFileNode(n);
            }
            parsed = layoutCanvasGraph({
              ...graph,
              nodes: clonedNodes as unknown as CanvasGraphInput["nodes"],
            });
          } else if (mode === "patch") {
            if (!nodeId) {
              throw new McpValidationError('"nodeId" is required when mode="patch".');
            }
            if (!ops || ops.length === 0) {
              throw new McpValidationError('"ops" is required when mode="patch".');
            }
            const existing = await services.nodes.getNode(ctx, nodeId);
            if (!existing) {
              throw new McpNotFoundError(`Node "${nodeId}" not found.`);
            }
            assertSpaceAccess(ctx, existing.spaceId, "edit_canvas");
            if (existing.type !== "canvas") {
              throw new McpValidationError(`Node "${nodeId}" has type "${existing.type}", expected "canvas".`);
            }
            const preparedOps: CanvasPatchOp[] = [];
            for (const rawOp of ops) {
              if (rawOp.op === "add_node" && rawOp.node && typeof rawOp.node === "object") {
                const nodeCopy = { ...(rawOp.node as Record<string, unknown>) };
                await enrichFileNode(nodeCopy);
                preparedOps.push({ op: "add_node", node: nodeCopy as CanvasNode });
              } else {
                preparedOps.push(rawOp as unknown as CanvasPatchOp);
              }
            }
            parsed = patchCanvasDocument(existing.content, preparedOps);
          } else {
            if (document === undefined) {
              throw new McpValidationError('"document" is required when mode="replace".');
            }
            const rawDoc = parseJsonDocument(document, "JSON Canvas document");
            parsed = jsonCanvasDocumentSchema.parse(rawDoc);
          }

          // Verify canvas edge endpoints and referenced workspace nodeIds.
          const canvasNodeIds = new Set(parsed.nodes.map((item) => item.id));
          for (const edge of parsed.edges as CanvasEdge[]) {
            if (!canvasNodeIds.has(edge.fromNode)) {
              throw new McpValidationError(
                `Canvas edge "${edge.id}" references missing fromNode "${edge.fromNode}".`,
              );
            }
            if (!canvasNodeIds.has(edge.toNode)) {
              throw new McpValidationError(
                `Canvas edge "${edge.id}" references missing toNode "${edge.toNode}".`,
              );
            }
          }

          const checkedNodeIds = new Set<string>();
          for (const canvasNode of parsed.nodes) {
            if (canvasNode.type === "file" && canvasNode.nodeId) {
              if (checkedNodeIds.has(canvasNode.nodeId)) continue;
              const refNode = await services.nodes.getNode(ctx, canvasNode.nodeId);
              if (!refNode) {
                throw new McpValidationError(
                  `Referenced workspace nodeId "${canvasNode.nodeId}" in canvas file node "${canvasNode.id}" does not exist.`,
                );
              }
              assertSpaceAccess(ctx, refNode.spaceId, "edit_canvas");
              checkedNodeIds.add(canvasNode.nodeId);
            }
          }

          const node = await upsertTypedNode(
            services,
            ctx,
            "edit_canvas",
            "canvas",
            { nodeId, spaceId, parentId, title, icon, expectedVersion },
            JSON.stringify(parsed),
          );

          const receipt = toNodeReceiptSummary(node, {
            mode,
            nodeCount: parsed.nodes.length,
            edgeCount: parsed.edges.length,
          });
          return new ToolReceipt(receipt);
        }),
    );
  }
}

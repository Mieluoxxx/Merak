import {
  canvasEdgeSchema,
  canvasNodeSchema,
  commentThreadDtoSchema,
  commentThreadStatusSchema,
  mediaDtoSchema,
  mediaWithRefsDtoSchema,
  nodeActorSchema,
  nodeAppearanceSchema,
  nodePropertiesSchema,
  nodeRevisionDetailDtoSchema,
  nodeRevisionDtoSchema,
  nodeTreeItemDtoSchema,
  nodeTypeSchema,
  searchResultDtoSchema,
  spaceDtoSchema,
} from "@merak/shared";
import { z } from "zod";

export const nodeReceiptSummarySchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  parentId: z.string().nullable(),
  type: nodeTypeSchema,
  title: z.string(),
  version: z.number().int().positive(),
  isLocked: z.boolean(),
  updatedAt: z.string(),
  updatedByActor: nodeActorSchema.optional(),
  previewUrl: z.string(),
});

export const recentNodeSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  type: nodeTypeSchema,
  title: z.string(),
  version: z.number().int().positive(),
  updatedAt: z.string(),
});

// Top-level MCP outputSchema must remain an object schema because the SDK rejects root unions.
export const getWorkspaceOutputSchema = z.object({
  format: z.enum(["compact", "json"]).describe("Actual output format returned."),
  compactSpaces: z
    .string()
    .optional()
    .describe('Line-formatted accessible spaces list (when spaceId is omitted and format="compact").'),
  compactTree: z
    .string()
    .optional()
    .describe('Line-formatted node tree with IDs, [locked], and versions (when spaceId is set and format="compact").'),
  hint: z.string().optional(),
  spaces: z
    .array(spaceDtoSchema)
    .optional()
    .describe('Accessible spaces array (only when spaceId is omitted and format="json").'),
  space: spaceDtoSchema
    .optional()
    .describe('Target space metadata (only when spaceId is set and format="json").'),
  tree: z
    .array(nodeTreeItemDtoSchema)
    .optional()
    .describe('Nested space node tree (only when spaceId is set and format="json").'),
  openCommentCounts: z
    .record(z.string(), z.number().int().nonnegative())
    .optional()
    .describe('Map of nodeId -> open comment thread count (when format="json").'),
  recent: z
    .array(recentNodeSchema)
    .optional()
    .describe("Most recently updated nodes when includeRecent > 0."),
});

export const searchWorkspaceOutputSchema = z.object({
  query: z.string(),
  count: z.number().int().nonnegative(),
  results: z.array(searchResultDtoSchema),
});

export const manageSpaceOutputSchema = z.object({
  action: z.enum(["created", "updated", "deleted"]),
  space: spaceDtoSchema.optional().describe("Present for action='created' or 'updated'."),
  spaceId: z.string().optional().describe("Present for action='deleted'."),
  name: z.string().optional().describe("Deleted space name when action='deleted'."),
});

export const getAuthoringGuideOutputSchema = z.object({
  markdown: z.record(z.string(), z.unknown()).optional(),
  htmlSdk: z.record(z.string(), z.unknown()).optional(),
  excalidraw: z.record(z.string(), z.unknown()).optional(),
  canvas: z.record(z.string(), z.unknown()).optional(),
});

const markdownOutlineSchema = z.object({
  totalLines: z.number().int().nonnegative(),
  totalChars: z.number().int().nonnegative(),
  headings: z.array(
    z.object({
      level: z.number().int().min(1).max(6),
      heading: z.string(),
      startLine: z.number().int().positive(),
      endLine: z.number().int().nonnegative(),
      charCount: z.number().int().nonnegative(),
    }),
  ),
  directives: z.array(
    z.object({
      kind: z.enum(["child", "embed", "columns", "image", "equation"]),
      line: z.number().int().positive(),
      nodeId: z.string().optional(),
      url: z.string().optional(),
    }),
  ),
});

const excalidrawOutlineSchema = z.object({
  elementCount: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  elements: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
      text: z.string().optional(),
      containerId: z.string().nullable().optional(),
      startBindingElementId: z.string().nullable().optional(),
      endBindingElementId: z.string().nullable().optional(),
    }),
  ),
});

const canvasOutlineSchema = z.object({
  nodeCount: z.number().int().nonnegative(),
  edgeCount: z.number().int().nonnegative(),
  nodes: z.array(
    z.object({
      id: z.string(),
      type: z.enum(["text", "file", "link", "group"]),
      label: z.string(),
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
      nodeId: z.string().optional(),
      mediaId: z.string().optional(),
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string(),
      fromNode: z.string(),
      toNode: z.string(),
      label: z.string().optional(),
    }),
  ),
});

const htmlOutlineSchema = z.object({
  totalLines: z.number().int().nonnegative(),
  totalChars: z.number().int().nonnegative(),
  title: z.string().nullable(),
  elementIds: z.array(
    z.object({
      id: z.string(),
      line: z.number().int().positive(),
    }),
  ),
});

const folderOutlineSchema = z.object({
  note: z.string(),
});

export const readNodeOutputSchema = nodeReceiptSummarySchema.extend({
  mode: z.enum(["meta", "outline", "slice", "full"]),
  icon: z.string().nullable(),
  hasChildren: z.boolean().optional(),
  createdAt: z.string(),
  createdBy: z.string(),
  createdByActor: nodeActorSchema.optional(),
  updatedBy: z.string(),
  appearance: nodeAppearanceSchema,
  properties: nodePropertiesSchema,
  totalChars: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative(),
  openComments: z.array(commentThreadDtoSchema).optional(),
  outline: z
    .union([
      markdownOutlineSchema,
      excalidrawOutlineSchema,
      canvasOutlineSchema,
      htmlOutlineSchema,
      folderOutlineSchema,
    ])
    .optional()
    .describe("Present when mode='outline'."),
  hint: z.string().optional(),
  elements: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe("Matched Excalidraw elements when mode='slice' with elementIds."),
  nodes: z
    .array(canvasNodeSchema)
    .optional()
    .describe("Matched JSON Canvas nodes when mode='slice' with elementIds."),
  edges: z
    .array(canvasEdgeSchema)
    .optional()
    .describe("Matched JSON Canvas edges when mode='slice' with elementIds."),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().nonnegative().optional(),
  truncated: z.boolean().optional(),
  text: z
    .string()
    .optional()
    .describe("Line-numbered text slice when mode='slice'."),
  content: z
    .string()
    .optional()
    .describe("Raw unnumbered node body when mode='full'."),
});

export const createNodesOutputSchema = z.object({
  createdCount: z.number().int().nonnegative(),
  nodes: z.array(
    nodeReceiptSummarySchema.extend({
      contentChars: z.number().int().nonnegative().optional(),
      linkedMediaIds: z.array(z.string()).optional(),
      warnings: z.array(z.string()).optional(),
    }),
  ),
  refs: z.record(z.string(), z.string()).optional(),
  deduplicated: z.boolean().optional(),
});

export const manageNodeOutputSchema = z.object({
  action: z.enum([
    "list_trash",
    "restored",
    "renamed",
    "properties_updated",
    "soft_deleted",
    "moved",
  ]),
  count: z.number().int().nonnegative().optional(),
  items: z
    .array(
      z.object({
        id: z.string(),
        spaceId: z.string(),
        type: nodeTypeSchema,
        title: z.string(),
        deletedAt: z.string().nullable(),
      }),
    )
    .optional(),
  node: nodeReceiptSummarySchema.optional(),
  properties: nodePropertiesSchema.optional(),
  nodeId: z.string().optional(),
  spaceId: z.string().optional(),
  recoverable: z.boolean().optional(),
});

export const nodeRevisionsOutputSchema = z.object({
  action: z.enum(["list", "get", "diff", "pinned", "restored"]),
  nodeId: z.string().optional(),
  currentVersion: z.number().int().positive().optional(),
  revisions: z.array(nodeRevisionDtoSchema).optional(),
  revision: z.union([nodeRevisionDetailDtoSchema, nodeRevisionDtoSchema]).optional(),
  fromVersion: z.number().int().positive().optional(),
  toVersion: z.number().int().positive().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  coarse: z.boolean().optional(),
  diff: z.string().optional(),
  restoredFrom: z.union([z.string(), z.number().int().positive()]).optional(),
  node: nodeReceiptSummarySchema.optional(),
});

export const editDocOutputSchema = nodeReceiptSummarySchema.extend({
  appliedEdits: z.number().int().positive(),
  totalChars: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative(),
  linkedMediaIds: z.array(z.string()).optional(),
  warnings: z.array(z.string()).optional(),
});

export const publishHtmlArtifactOutputSchema = nodeReceiptSummarySchema.extend({
  totalChars: z.number().int().nonnegative(),
  uiSdkAssets: z.object({
    uiSdkWebCss: z.string(),
    merakCss: z.string(),
    merakJs: z.string(),
    manifest: z.string(),
  }),
  warnings: z.array(z.string()),
});

export const patchHtmlArtifactOutputSchema = nodeReceiptSummarySchema.extend({
  appliedEdits: z.number().int().positive(),
  totalChars: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
});

export const editExcalidrawOutputSchema = nodeReceiptSummarySchema.extend({
  mode: z.enum(["layout_graph", "patch", "replace"]),
  elementCount: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
});

export const editCanvasOutputSchema = nodeReceiptSummarySchema.extend({
  mode: z.enum(["layout_graph", "patch", "replace"]),
  nodeCount: z.number().int().nonnegative(),
  edgeCount: z.number().int().nonnegative(),
});

export const listMediaOutputSchema = z.object({
  count: z.number().int().nonnegative(),
  media: z.array(mediaWithRefsDtoSchema),
});

export const uploadMediaOutputSchema = mediaDtoSchema.extend({
  mediaId: z.string(),
  markdown: z.string(),
});

const uploadTicketItemSchema = z.object({
  ref: z.string().optional(),
  filename: z.string(),
  ticket: z.string(),
  uploadPath: z.string(),
  uploadUrl: z.string(),
  expiresAt: z.string(),
  maxBytes: z.number().int().positive(),
  curlExample: z.string(),
});

export const createUploadTicketOutputSchema = z.object({
  count: z.number().int().positive().optional(),
  tickets: z.array(uploadTicketItemSchema).optional(),
  ref: z.string().optional(),
  filename: z.string().optional(),
  ticket: z.string().optional(),
  uploadPath: z.string().optional(),
  uploadUrl: z.string().optional(),
  expiresAt: z.string(),
  maxBytes: z.number().int().positive().optional(),
  curlExample: z.string().optional(),
});

export const deleteMediaOutputSchema = z.object({
  action: z.literal("deleted"),
  mediaId: z.string(),
});

export const manageCommentsOutputSchema = z.object({
  action: z.enum(["list", "created", "replied", "resolved", "open", "deleted"]),
  nodeId: z.string().optional(),
  count: z.number().int().nonnegative().optional(),
  threads: z.array(commentThreadDtoSchema).optional(),
  thread: commentThreadDtoSchema.optional(),
  threadId: z.string().optional(),
  status: commentThreadStatusSchema.optional(),
});

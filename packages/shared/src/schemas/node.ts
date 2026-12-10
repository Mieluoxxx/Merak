import { z } from "zod";

export const nodeTypeSchema = z.enum(["doc", "excalidraw", "html", "canvas", "folder"]);
export type NodeType = z.infer<typeof nodeTypeSchema>;

export const docFontStyleSchema = z.enum(["sans", "serif", "mono"]);
export type DocFontStyle = z.infer<typeof docFontStyleSchema>;

export const nodeAppearanceSchema = z.object({
  fontStyle: docFontStyleSchema.default("sans"),
  smallText: z.boolean().default(false),
  fullWidth: z.boolean().default(false),
});
export type NodeAppearance = z.infer<typeof nodeAppearanceSchema>;

export const DEFAULT_NODE_APPEARANCE: NodeAppearance = {
  fontStyle: "sans",
  smallText: false,
  fullWidth: false,
};

export const nodePropertyTypeSchema = z.enum([
  "text",
  "select",
  "multi_select",
  "date",
  "url",
  "checkbox",
]);
export type NodePropertyType = z.infer<typeof nodePropertyTypeSchema>;

export const nodePropertyValueSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), value: z.string().max(1000) }),
  z.object({ type: z.literal("select"), value: z.string().trim().max(100).nullable() }),
  z.object({
    type: z.literal("multi_select"),
    value: z.array(z.string().trim().min(1).max(64)).max(30),
  }),
  z.object({ type: z.literal("date"), value: z.string().trim().max(64).nullable() }),
  z.object({ type: z.literal("url"), value: z.string().trim().max(2048).nullable() }),
  z.object({ type: z.literal("checkbox"), value: z.boolean() }),
]);
export type NodePropertyValue = z.infer<typeof nodePropertyValueSchema>;

export const nodePropertiesSchema = z
  .record(z.string().trim().min(1).max(64), nodePropertyValueSchema)
  .refine((obj) => Object.keys(obj).length <= 40, "At most 40 properties per node");
export type NodeProperties = z.infer<typeof nodePropertiesSchema>;

export const nodePropertiesPatchSchema = z.record(
  z.string().trim().min(1).max(64),
  nodePropertyValueSchema.nullable(),
);
export type NodePropertiesPatch = z.infer<typeof nodePropertiesPatchSchema>;

export const nodeActorSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["human", "agent"]),
  tokenName: z.string().nullable().optional(),
});
export type NodeActorDto = z.infer<typeof nodeActorSchema>;

export const nodeSummaryDtoSchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  parentId: z.string().nullable(),
  type: nodeTypeSchema,
  title: z.string(),
  icon: z.string().nullable(),
  sortOrder: z.string(),
  version: z.number().int().positive(),
  isLocked: z.boolean(),
  createdAt: z.string(),
  createdBy: z.string(),
  updatedAt: z.string(),
  updatedBy: z.string(),
  createdByActor: nodeActorSchema.optional(),
  updatedByActor: nodeActorSchema.optional(),
  hasChildren: z.boolean().optional(),
});
export type NodeSummaryDto = z.infer<typeof nodeSummaryDtoSchema>;

export const nodeDetailDtoSchema = nodeSummaryDtoSchema.extend({
  content: z.string(),
  appearance: nodeAppearanceSchema,
  properties: nodePropertiesSchema,
  deletedAt: z.string().nullable(),
});
export type NodeDetailDto = z.infer<typeof nodeDetailDtoSchema>;

export interface NodeTreeItemDto extends NodeSummaryDto {
  children: NodeTreeItemDto[];
}

export const nodeTreeItemDtoSchema: z.ZodType<NodeTreeItemDto> =
  nodeSummaryDtoSchema.extend({
    children: z.lazy(() => z.array(nodeTreeItemDtoSchema)),
  });

export const createNodeInputSchema = z.object({
  spaceId: z.string().min(1),
  parentId: z.string().min(1).nullable().optional(),
  type: nodeTypeSchema,
  title: z.string().trim().min(1).max(200),
  icon: z.string().trim().max(64).nullable().optional(),
  content: z.string().optional(),
  sortOrder: z.string().min(1).max(128).optional(),
  appearance: nodeAppearanceSchema.partial().optional(),
  properties: nodePropertiesSchema.optional(),
});
export type CreateNodeInput = z.infer<typeof createNodeInputSchema>;

export const updateNodeInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  icon: z.string().trim().max(64).nullable().optional(),
  content: z.string().optional(),
  isLocked: z.boolean().optional(),
  appearance: nodeAppearanceSchema.partial().optional(),
  properties: nodePropertiesSchema.optional(),
  propertiesPatch: nodePropertiesPatchSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
  collabSync: z.boolean().optional(),
  collabGeneration: z.number().int().positive().optional(),
  collabSeq: z.number().int().nonnegative().optional(),
});
export type UpdateNodeInput = z.infer<typeof updateNodeInputSchema>;

export const patchDocInputSchema = z.object({
  oldText: z.string().min(1),
  newText: z.string(),
  replaceAll: z.boolean().optional(),
  expectedVersion: z.number().int().positive().optional(),
});
export type PatchDocInput = z.infer<typeof patchDocInputSchema>;

export const moveNodeInputSchema = z.object({
  parentId: z.string().min(1).nullable(),
  sortOrder: z.string().min(1).max(128),
});
export type MoveNodeInput = z.infer<typeof moveNodeInputSchema>;

export const searchResultDtoSchema = z.object({
  nodeId: z.string(),
  spaceId: z.string(),
  type: nodeTypeSchema,
  title: z.string(),
  snippet: z.string(),
  rank: z.number(),
  version: z.number().int().positive().optional(),
  updatedAt: z.string().optional(),
  path: z.string().optional(),
});
export type SearchResultDto = z.infer<typeof searchResultDtoSchema>;

export const revisionEncodingSchema = z.enum(["utf8", "gzip", "zstd", "zstd_delta"]);
export type RevisionEncoding = z.infer<typeof revisionEncodingSchema>;

export const nodeRevisionDtoSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  version: z.number().int().positive(),
  title: z.string(),
  actorType: z.enum(["human", "agent"]),
  actorId: z.string(),
  actorName: z.string().optional(),
  tokenId: z.string().nullable(),
  tokenName: z.string().nullable(),
  summary: z.string().nullable(),
  contentSha256: z.string().optional(),
  contentBytes: z.number().int().nonnegative().optional(),
  storedBytes: z.number().int().nonnegative().optional(),
  encoding: revisionEncodingSchema.optional(),
  editCount: z.number().int().positive().optional(),
  isPinned: z.boolean().optional(),
  pinLabel: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
});
export type NodeRevisionDto = z.infer<typeof nodeRevisionDtoSchema>;

export const nodeRevisionDetailDtoSchema = nodeRevisionDtoSchema.extend({
  content: z.string(),
});
export type NodeRevisionDetailDto = z.infer<typeof nodeRevisionDetailDtoSchema>;

export const updateNodeRevisionInputSchema = z.object({
  isPinned: z.boolean().optional(),
  pinLabel: z.string().trim().max(120).nullable().optional(),
});
export type UpdateNodeRevisionInput = z.infer<typeof updateNodeRevisionInputSchema>;

export const nodeRevisionContributorStatSchema = z.object({
  actorId: z.string(),
  actorType: z.enum(["human", "agent"]),
  actorName: z.string(),
  tokenName: z.string().nullable().optional(),
  revisionCount: z.number().int().nonnegative(),
  editCount: z.number().int().nonnegative(),
  lastEditedAt: z.string(),
});
export type NodeRevisionContributorStat = z.infer<typeof nodeRevisionContributorStatSchema>;

export const nodeRevisionDailyActivitySchema = z.object({
  date: z.string(),
  revisions: z.number().int().nonnegative(),
  edits: z.number().int().nonnegative(),
});
export type NodeRevisionDailyActivity = z.infer<typeof nodeRevisionDailyActivitySchema>;

export const nodeRevisionStatsDtoSchema = z.object({
  nodeId: z.string(),
  totalRevisions: z.number().int().nonnegative(),
  totalEdits: z.number().int().nonnegative(),
  pinnedCount: z.number().int().nonnegative(),
  uniqueBlobCount: z.number().int().nonnegative(),
  deltaBlobCount: z.number().int().nonnegative(),
  totalRawBytes: z.number().int().nonnegative(),
  totalStoredBytes: z.number().int().nonnegative(),
  contributors: z.array(nodeRevisionContributorStatSchema),
  dailyActivity: z.array(nodeRevisionDailyActivitySchema),
});
export type NodeRevisionStatsDto = z.infer<typeof nodeRevisionStatsDtoSchema>;

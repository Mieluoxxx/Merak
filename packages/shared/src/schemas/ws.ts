import { z } from "zod";
import { spaceMemberRoleSchema } from "./space.js";

const actorTypeSchema = z.enum(["human", "agent"]).optional();
const updateSourceSchema = z.enum(["api", "collab", "mcp"]).optional();

export const collabPresenceActivitySchema = z.enum(["viewing", "editing"]);
export type CollabPresenceActivity = z.infer<typeof collabPresenceActivitySchema>;

export const collabPeerPresenceSchema = z.object({
  clientKey: z.string(),
  userId: z.string(),
  name: z.string(),
  email: z.string().optional(),
  color: z.string(),
  actorType: z.enum(["human", "agent"]),
  actorLabel: z.string().optional(),
  state: collabPresenceActivitySchema,
  lastActiveAt: z.number(),
  clientId: z.number().int().nonnegative().optional(),
});
export type CollabPeerPresence = z.infer<typeof collabPeerPresenceSchema>;

export const wsServerEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("node.created"),
    spaceId: z.string(),
    nodeId: z.string(),
    parentId: z.string().nullable(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal("node.updated"),
    spaceId: z.string(),
    nodeId: z.string(),
    version: z.number().int().positive(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
    source: updateSourceSchema,
  }),
  z.object({
    type: z.literal("node.deleted"),
    spaceId: z.string(),
    nodeId: z.string(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal("tree.changed"),
    spaceId: z.string(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal("space.changed"),
    spaceId: z.string(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal("media.created"),
    spaceId: z.string().nullable(),
    mediaId: z.string(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal("media.deleted"),
    spaceId: z.string().nullable(),
    mediaId: z.string(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal("comment.changed"),
    spaceId: z.string(),
    nodeId: z.string(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal("pong"),
  }),
  z.object({
    type: z.literal("collab.sync.state"),
    nodeId: z.string(),
    spaceId: z.string(),
    role: spaceMemberRoleSchema,
    isLocked: z.boolean(),
    collabGeneration: z.number().int().positive(),
    latestSeq: z.number().int().nonnegative(),
    projectedSeq: z.number().int().nonnegative().optional(),
    roomAlias: z.number().int().positive().max(65535).optional(),
    update: z.string().nullable(),
    stateVector: z.string().nullable(),
    contentVersion: z.number().int().positive(),
    needsSeed: z.boolean(),
    seedContent: z.string().optional(),
    seedConflict: z.boolean().optional(),
    resetRequired: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("collab.sync.update"),
    nodeId: z.string(),
    spaceId: z.string(),
    collabGeneration: z.number().int().positive(),
    seq: z.number().int().nonnegative(),
    update: z.string(),
    actorId: z.string(),
  }),
  z.object({
    type: z.literal("collab.sync.ack"),
    nodeId: z.string(),
    collabGeneration: z.number().int().positive(),
    seq: z.number().int().positive(),
  }),
  z.object({
    type: z.literal("collab.sync.reset"),
    nodeId: z.string(),
    spaceId: z.string(),
    version: z.number().int().positive(),
    collabGeneration: z.number().int().positive(),
    actorId: z.string(),
    actorType: actorTypeSchema,
    actorLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal("collab.awareness.update"),
    nodeId: z.string(),
    spaceId: z.string(),
    update: z.string(),
  }),
  z.object({
    type: z.literal("collab.awareness.remove"),
    nodeId: z.string(),
    spaceId: z.string(),
    clientIds: z.array(z.number().int().nonnegative()),
  }),
  z.object({
    type: z.literal("collab.presence.state"),
    nodeId: z.string(),
    spaceId: z.string(),
    peers: z.array(collabPeerPresenceSchema),
  }),
  z.object({
    type: z.literal("collab.error"),
    nodeId: z.string(),
    code: z.enum([
      "FORBIDDEN",
      "READ_ONLY",
      "NODE_LOCKED",
      "INVALID_UPDATE",
      "NOT_FOUND",
      "STALE_GENERATION",
    ]),
    message: z.string(),
  }),
]);
export type WsServerEvent = z.infer<typeof wsServerEventSchema>;

export const wsClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("subscribe"),
    spaceId: z.string().min(1),
  }),
  z.object({
    type: z.literal("unsubscribe"),
    spaceId: z.string().min(1),
  }),
  z.object({
    type: z.literal("ping"),
  }),
  z.object({
    type: z.literal("collab.join"),
    nodeId: z.string().min(1),
    stateVector: z.string().optional(),
    collabGeneration: z.number().int().positive().optional(),
    color: z.string().max(32).optional(),
    clientId: z.number().int().nonnegative().optional(),
    binary: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("collab.leave"),
    nodeId: z.string().min(1),
  }),
  z.object({
    type: z.literal("collab.sync.update"),
    nodeId: z.string().min(1),
    collabGeneration: z.number().int().positive(),
    update: z.string().min(1),
    seed: z.boolean().optional(),
    contentVersion: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal("collab.awareness.update"),
    nodeId: z.string().min(1),
    update: z.string().min(1),
    clientId: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("collab.presence"),
    nodeId: z.string().min(1),
    state: collabPresenceActivitySchema,
    color: z.string().max(32).optional(),
    clientId: z.number().int().nonnegative().optional(),
  }),
]);
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>;

import { z } from "zod";

const actorTypeSchema = z.enum(["human", "agent"]).optional();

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
]);
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>;

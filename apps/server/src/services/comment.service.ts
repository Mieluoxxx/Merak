import type {
  CommentMessageDto,
  CommentThreadDto,
  CreateCommentThreadInput,
  ReplyCommentInput,
  SpaceMemberRole,
  UpdateCommentMessageInput,
  UpdateCommentThreadInput,
} from "@merak/shared";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { MerakDb } from "../auth/index.js";
import {
  assertSpaceRole,
  requireSpaceAccess,
  requireWritePermission,
} from "../auth/middleware.js";
import { dbDialect, type PgMerakDb } from "../db/client.js";
import * as schema from "../db/schema.js";
import type { DbProvider } from "../env.js";
import { ForbiddenError, NotFoundError } from "./errors.js";
import type { AuthContext, CommentService, RealtimeBroadcaster } from "./types.js";

type ThreadRow = typeof schema.commentThreads.$inferSelect;
type NodeRow = typeof schema.nodes.$inferSelect;
type SpaceRow = typeof schema.spaces.$inferSelect;

export interface CommentServiceDeps {
  db: MerakDb;
  realtime: RealtimeBroadcaster;
  dialect?: DbProvider;
}

export function createCommentService(deps: CommentServiceDeps): CommentService {
  const { db, realtime, dialect = dbDialect } = deps;

  async function assertNodeAccess(
    ctx: AuthContext,
    nodeId: string,
    requireTokenWrite: boolean,
  ): Promise<{ node: NodeRow; space: SpaceRow; role: SpaceMemberRole }> {
    const rows = await db
      .select({
        node: schema.nodes,
        space: schema.spaces,
        role: schema.spaceMembers.role,
      })
      .from(schema.nodes)
      .innerJoin(schema.spaces, eq(schema.nodes.spaceId, schema.spaces.id))
      .innerJoin(
        schema.spaceMembers,
        and(
          eq(schema.spaceMembers.spaceId, schema.spaces.id),
          eq(schema.spaceMembers.userId, ctx.userId),
        ),
      )
      .where(
        and(
          eq(schema.nodes.id, nodeId),
          isNull(schema.nodes.deletedAt),
        ),
      )
      .limit(1);

    const match = rows[0];
    if (!match) {
      throw new NotFoundError("Node not found");
    }
    requireSpaceAccess(ctx, match.space.id);
    if (requireTokenWrite) {
      requireWritePermission(ctx);
    }
    return {
      node: match.node,
      space: match.space,
      role: match.role as SpaceMemberRole,
    };
  }

  async function hydrateThreads(rows: ThreadRow[]): Promise<CommentThreadDto[]> {
    if (rows.length === 0) return [];
    const threadIds = rows.map((row) => row.id);
    const messageRows = await db
      .select({
        message: schema.commentMessages,
        author: {
          id: schema.user.id,
          name: schema.user.name,
          email: schema.user.email,
          image: schema.user.image,
        },
      })
      .from(schema.commentMessages)
      .innerJoin(schema.user, eq(schema.commentMessages.authorId, schema.user.id))
      .where(inArray(schema.commentMessages.threadId, threadIds))
      .orderBy(asc(schema.commentMessages.createdAt), asc(schema.commentMessages.id));

    const messagesByThread = new Map<string, CommentMessageDto[]>();
    for (const row of messageRows) {
      const list = messagesByThread.get(row.message.threadId) ?? [];
      list.push({
        id: row.message.id,
        threadId: row.message.threadId,
        body: row.message.body,
        author: {
          id: row.author.id,
          name: row.author.name,
          email: row.author.email,
          image: row.author.image ?? null,
        },
        createdAt: row.message.createdAt,
        updatedAt: row.message.updatedAt,
      });
      messagesByThread.set(row.message.threadId, list);
    }

    return rows.map((row) => ({
      id: row.id,
      nodeId: row.nodeId,
      blockIndex: row.blockIndex,
      blockType: row.blockType,
      quote: row.quote,
      status: row.status,
      resolvedBy: row.resolvedBy ?? null,
      resolvedAt: row.resolvedAt ?? null,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      messages: messagesByThread.get(row.id) ?? [],
    }));
  }

  async function getHydratedThreadOrThrow(nodeId: string, threadId: string): Promise<CommentThreadDto> {
    const rows = await db
      .select()
      .from(schema.commentThreads)
      .where(and(eq(schema.commentThreads.id, threadId), eq(schema.commentThreads.nodeId, nodeId)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new NotFoundError("Comment thread not found");
    }
    const hydrated = await hydrateThreads([row]);
    const dto = hydrated[0];
    if (!dto) {
      throw new NotFoundError("Comment thread not found");
    }
    return dto;
  }

  function publishCommentChanged(ctx: AuthContext, spaceId: string, nodeId: string): void {
    realtime.publish({
      type: "comment.changed",
      spaceId,
      nodeId,
      actorId: ctx.userId,
      actorType: ctx.actorType,
      actorLabel: ctx.tokenName,
    });
  }

  return {
    async listThreads(ctx, nodeId, opts) {
      await assertNodeAccess(ctx, nodeId, false);
      const condition = opts?.includeResolved
        ? eq(schema.commentThreads.nodeId, nodeId)
        : and(eq(schema.commentThreads.nodeId, nodeId), eq(schema.commentThreads.status, "open"));

      const rows = await db
        .select()
        .from(schema.commentThreads)
        .where(condition)
        .orderBy(asc(schema.commentThreads.blockIndex), asc(schema.commentThreads.createdAt));

      return hydrateThreads(rows);
    },

    async createThread(ctx, nodeId, input: CreateCommentThreadInput) {
      const { space } = await assertNodeAccess(ctx, nodeId, true);
      const now = new Date().toISOString();
      const threadId = `thd_${nanoid(12)}`;
      const messageId = `msg_${nanoid(12)}`;

      if (dialect === "postgres") {
        await (db as unknown as PgMerakDb).transaction(async (pgTx) => {
          const tx = pgTx as unknown as MerakDb;
          await tx.insert(schema.commentThreads).values({
            id: threadId,
            nodeId,
            blockIndex: input.blockIndex,
            blockType: input.blockType,
            quote: input.quote,
            status: "open",
            resolvedBy: null,
            resolvedAt: null,
            createdBy: ctx.userId,
            createdAt: now,
            updatedAt: now,
          });

          await tx.insert(schema.commentMessages).values({
            id: messageId,
            threadId,
            body: input.body,
            authorId: ctx.userId,
            createdAt: now,
            updatedAt: now,
          });
        });
      } else {
        db.transaction((tx) => {
          tx.insert(schema.commentThreads)
            .values({
              id: threadId,
              nodeId,
              blockIndex: input.blockIndex,
              blockType: input.blockType,
              quote: input.quote,
              status: "open",
              resolvedBy: null,
              resolvedAt: null,
              createdBy: ctx.userId,
              createdAt: now,
              updatedAt: now,
            })
            .run();

          tx.insert(schema.commentMessages)
            .values({
              id: messageId,
              threadId,
              body: input.body,
              authorId: ctx.userId,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        });
      }

      publishCommentChanged(ctx, space.id, nodeId);
      return getHydratedThreadOrThrow(nodeId, threadId);
    },

    async replyToThread(ctx, nodeId, threadId, input: ReplyCommentInput) {
      const { space } = await assertNodeAccess(ctx, nodeId, true);
      await getHydratedThreadOrThrow(nodeId, threadId);

      const now = new Date().toISOString();
      const messageId = `msg_${nanoid(12)}`;

      if (dialect === "postgres") {
        await (db as unknown as PgMerakDb).transaction(async (pgTx) => {
          const tx = pgTx as unknown as MerakDb;
          await tx.insert(schema.commentMessages).values({
            id: messageId,
            threadId,
            body: input.body,
            authorId: ctx.userId,
            createdAt: now,
            updatedAt: now,
          });

          await tx
            .update(schema.commentThreads)
            .set({ updatedAt: now })
            .where(eq(schema.commentThreads.id, threadId));
        });
      } else {
        db.transaction((tx) => {
          tx.insert(schema.commentMessages)
            .values({
              id: messageId,
              threadId,
              body: input.body,
              authorId: ctx.userId,
              createdAt: now,
              updatedAt: now,
            })
            .run();

          tx.update(schema.commentThreads)
            .set({ updatedAt: now })
            .where(eq(schema.commentThreads.id, threadId))
            .run();
        });
      }

      publishCommentChanged(ctx, space.id, nodeId);
      return getHydratedThreadOrThrow(nodeId, threadId);
    },

    async updateThread(ctx, nodeId, threadId, input: UpdateCommentThreadInput) {
      const { space, role } = await assertNodeAccess(ctx, nodeId, true);
      const thread = await getHydratedThreadOrThrow(nodeId, threadId);
      if (role === "viewer" && thread.createdBy !== ctx.userId) {
        throw new ForbiddenError("Viewers can only update comment threads they created");
      }

      const now = new Date().toISOString();
      const updates: Partial<typeof schema.commentThreads.$inferInsert> = {
        updatedAt: now,
      };
      if (input.status !== undefined) {
        updates.status = input.status;
        if (input.status === "resolved") {
          updates.resolvedBy = ctx.userId;
          updates.resolvedAt = now;
        } else {
          updates.resolvedBy = null;
          updates.resolvedAt = null;
        }
      }
      if (input.blockIndex !== undefined) updates.blockIndex = input.blockIndex;
      if (input.blockType !== undefined) updates.blockType = input.blockType;
      if (input.quote !== undefined) updates.quote = input.quote;

      await db
        .update(schema.commentThreads)
        .set(updates)
        .where(and(eq(schema.commentThreads.id, threadId), eq(schema.commentThreads.nodeId, nodeId)));

      publishCommentChanged(ctx, space.id, nodeId);
      return getHydratedThreadOrThrow(nodeId, threadId);
    },

    async updateMessage(ctx, nodeId, threadId, messageId, input: UpdateCommentMessageInput) {
      const { space, role } = await assertNodeAccess(ctx, nodeId, true);
      await getHydratedThreadOrThrow(nodeId, threadId);

      const rows = await db
        .select()
        .from(schema.commentMessages)
        .where(and(eq(schema.commentMessages.id, messageId), eq(schema.commentMessages.threadId, threadId)))
        .limit(1);

      const message = rows[0];
      if (!message) {
        throw new NotFoundError("Comment message not found");
      }
      if (message.authorId !== ctx.userId && role !== "owner") {
        throw new ForbiddenError("Cannot edit another user's comment");
      }

      const now = new Date().toISOString();
      await db
        .update(schema.commentMessages)
        .set({ body: input.body, updatedAt: now })
        .where(eq(schema.commentMessages.id, messageId));

      await db
        .update(schema.commentThreads)
        .set({ updatedAt: now })
        .where(eq(schema.commentThreads.id, threadId));

      publishCommentChanged(ctx, space.id, nodeId);
      return getHydratedThreadOrThrow(nodeId, threadId);
    },

    async deleteMessage(ctx, nodeId, threadId, messageId) {
      const { space, role } = await assertNodeAccess(ctx, nodeId, true);
      await getHydratedThreadOrThrow(nodeId, threadId);

      const rows = await db
        .select()
        .from(schema.commentMessages)
        .where(and(eq(schema.commentMessages.id, messageId), eq(schema.commentMessages.threadId, threadId)))
        .limit(1);

      const message = rows[0];
      if (!message) {
        throw new NotFoundError("Comment message not found");
      }
      if (message.authorId !== ctx.userId && role !== "owner") {
        throw new ForbiddenError("Cannot delete another user's comment");
      }

      await db.delete(schema.commentMessages).where(eq(schema.commentMessages.id, messageId));

      const remaining = await db
        .select({ id: schema.commentMessages.id })
        .from(schema.commentMessages)
        .where(eq(schema.commentMessages.threadId, threadId))
        .limit(1);

      if (remaining.length === 0) {
        await db.delete(schema.commentThreads).where(eq(schema.commentThreads.id, threadId));
        publishCommentChanged(ctx, space.id, nodeId);
        return { threadDeleted: true, thread: null };
      }

      await db
        .update(schema.commentThreads)
        .set({ updatedAt: new Date().toISOString() })
        .where(eq(schema.commentThreads.id, threadId));

      publishCommentChanged(ctx, space.id, nodeId);
      const thread = await getHydratedThreadOrThrow(nodeId, threadId);
      return { threadDeleted: false, thread };
    },

    async deleteThread(ctx, nodeId, threadId) {
      const { space, role } = await assertNodeAccess(ctx, nodeId, true);
      const thread = await getHydratedThreadOrThrow(nodeId, threadId);
      if (thread.createdBy !== ctx.userId && role !== "owner") {
        throw new ForbiddenError("Cannot delete another user's comment thread");
      }

      await db
        .delete(schema.commentThreads)
        .where(and(eq(schema.commentThreads.id, threadId), eq(schema.commentThreads.nodeId, nodeId)));

      publishCommentChanged(ctx, space.id, nodeId);
    },

    async reanchorOpenThreads(nodeId: string, markdown: string): Promise<void> {
      const openThreads = await db
        .select({
          id: schema.commentThreads.id,
          blockIndex: schema.commentThreads.blockIndex,
          quote: schema.commentThreads.quote,
        })
        .from(schema.commentThreads)
        .where(
          and(
            eq(schema.commentThreads.nodeId, nodeId),
            eq(schema.commentThreads.status, "open"),
          ),
        );

      const candidates = openThreads.filter((t) => t.quote.trim().length > 0);
      if (candidates.length === 0) return;

      const blocks = markdown
        .replace(/\r\n/g, "\n")
        .split(/\n{2,}/)
        .map((b) => b.trim())
        .filter((b) => b.length > 0);

      for (const thread of candidates) {
        const needle = thread.quote.trim();
        const foundIndex = blocks.findIndex((block) => block.includes(needle));
        if (foundIndex !== -1 && foundIndex !== thread.blockIndex) {
          await db
            .update(schema.commentThreads)
            .set({ blockIndex: foundIndex })
            .where(eq(schema.commentThreads.id, thread.id));
        }
      }
    },

    async getOpenCountsBySpace(ctx: AuthContext, spaceId: string): Promise<Map<string, number>> {
      await assertSpaceRole(db, ctx, spaceId, "viewer");
      const rows = await db
        .select({ nodeId: schema.commentThreads.nodeId })
        .from(schema.commentThreads)
        .innerJoin(schema.nodes, eq(schema.commentThreads.nodeId, schema.nodes.id))
        .where(
          and(
            eq(schema.nodes.spaceId, spaceId),
            isNull(schema.nodes.deletedAt),
            eq(schema.commentThreads.status, "open"),
          ),
        );

      const counts = new Map<string, number>();
      for (const row of rows) {
        counts.set(row.nodeId, (counts.get(row.nodeId) ?? 0) + 1);
      }
      return counts;
    },
  };
}

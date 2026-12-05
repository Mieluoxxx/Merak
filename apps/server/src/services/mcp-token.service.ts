import crypto from "node:crypto";
import {
  type CreateMcpTokenInput,
  type McpTokenDto,
  mcpTokenScopeSchema,
} from "@merak/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { MerakDb } from "../auth/index.js";
import * as schema from "../db/schema.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "./errors.js";
import type { AuthContext, McpTokenService, RealtimeBroadcaster } from "./types.js";

type McpTokenRow = typeof schema.mcpTokens.$inferSelect;

function hashRawToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function isExpired(expiresAt: string | null, nowMs = Date.now()): boolean {
  if (expiresAt === null) return false;
  const expMs = Date.parse(expiresAt);
  return Number.isNaN(expMs) || expMs <= nowMs;
}

function toMcpTokenDto(row: McpTokenRow): McpTokenDto {
  const scopes = mcpTokenScopeSchema.parse(JSON.parse(row.scopesJson));
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    prefix: row.prefix,
    scopes,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

export function createMcpTokenService(
  db: MerakDb,
  realtime?: RealtimeBroadcaster,
): McpTokenService {
  const pendingLastUsed = new Map<string, string>();
  let lastUsedFlushTimer: ReturnType<typeof setTimeout> | null = null;

  async function flushLastUsed(): Promise<void> {
    if (lastUsedFlushTimer) {
      clearTimeout(lastUsedFlushTimer);
      lastUsedFlushTimer = null;
    }
    if (pendingLastUsed.size === 0) return;
    const entries = [...pendingLastUsed.entries()];
    pendingLastUsed.clear();
    for (const [id, ts] of entries) {
      try {
        await db
          .update(schema.mcpTokens)
          .set({ lastUsedAt: ts })
          .where(eq(schema.mcpTokens.id, id));
      } catch {
        // Ignore deleted token race during deferred flush.
      }
    }
  }

  function scheduleLastUsedTouch(tokenId: string): void {
    pendingLastUsed.set(tokenId, new Date().toISOString());
    if (lastUsedFlushTimer) return;
    lastUsedFlushTimer = setTimeout(() => {
      lastUsedFlushTimer = null;
      void flushLastUsed();
    }, 60_000);
    lastUsedFlushTimer.unref();
  }

  return {
    async listTokens(ctx: AuthContext): Promise<McpTokenDto[]> {
      if (ctx.authType === "mcp-token") {
        throw new ForbiddenError("MCP tokens cannot list API tokens");
      }

      const rows = await db
        .select()
        .from(schema.mcpTokens)
        .where(eq(schema.mcpTokens.userId, ctx.userId))
        .orderBy(desc(schema.mcpTokens.createdAt));

      const nowMs = Date.now();
      const expiredIds: string[] = [];
      const activeRows: McpTokenRow[] = [];
      for (const row of rows) {
        if (isExpired(row.expiresAt, nowMs)) {
          expiredIds.push(row.id);
        } else {
          activeRows.push(row);
        }
      }

      if (expiredIds.length > 0) {
        await db
          .delete(schema.mcpTokens)
          .where(
            and(
              eq(schema.mcpTokens.userId, ctx.userId),
              inArray(schema.mcpTokens.id, expiredIds),
            ),
          );
        for (const expiredId of expiredIds) {
          realtime?.revokeMcpToken?.(expiredId);
        }
      }

      return activeRows.map(toMcpTokenDto);
    },

    async createToken(
      ctx: AuthContext,
      input: CreateMcpTokenInput,
    ): Promise<{ token: McpTokenDto; rawToken: string }> {
      if (ctx.authType === "mcp-token") {
        throw new ForbiddenError("MCP tokens cannot create new tokens");
      }

      if (input.scopes.spaceIds !== "*") {
        const uniqueIds = [...new Set(input.scopes.spaceIds)];
        const memberships = await db
          .select({ spaceId: schema.spaceMembers.spaceId })
          .from(schema.spaceMembers)
          .where(
            and(
              eq(schema.spaceMembers.userId, ctx.userId),
              inArray(schema.spaceMembers.spaceId, uniqueIds),
            ),
          );
        if (memberships.length !== uniqueIds.length) {
          throw new BadRequestError("One or more scoped spaceIds do not exist or are inaccessible");
        }
      }

      const id = `tok_${nanoid(16)}`;
      const rawToken = `mrk_${crypto.randomBytes(24).toString("base64url")}`;
      const prefix = rawToken.slice(0, 12);
      const tokenHash = hashRawToken(rawToken);
      const now = new Date().toISOString();

      const row: McpTokenRow = {
        id,
        userId: ctx.userId,
        name: input.name,
        prefix,
        tokenHash,
        scopesJson: JSON.stringify(input.scopes),
        lastUsedAt: null,
        expiresAt: input.expiresAt ?? null,
        createdAt: now,
      };

      await db.insert(schema.mcpTokens).values(row);

      return {
        token: toMcpTokenDto(row),
        rawToken,
      };
    },

    async deleteToken(ctx: AuthContext, tokenId: string): Promise<void> {
      if (ctx.authType === "mcp-token") {
        throw new ForbiddenError("MCP tokens cannot delete tokens");
      }

      const rows = await db
        .select({ id: schema.mcpTokens.id })
        .from(schema.mcpTokens)
        .where(
          and(
            eq(schema.mcpTokens.id, tokenId),
            eq(schema.mcpTokens.userId, ctx.userId),
          ),
        )
        .limit(1);

      if (rows.length === 0) {
        throw new NotFoundError("MCP token not found");
      }

      await db
        .delete(schema.mcpTokens)
        .where(
          and(
            eq(schema.mcpTokens.id, tokenId),
            eq(schema.mcpTokens.userId, ctx.userId),
          ),
        );
      realtime?.revokeMcpToken?.(tokenId);
    },

    async verifyRawToken(rawToken: string): Promise<AuthContext | null> {
      if (!rawToken || !rawToken.startsWith("mrk_")) {
        return null;
      }

      const tokenHash = hashRawToken(rawToken);
      const rows = await db
        .select()
        .from(schema.mcpTokens)
        .where(eq(schema.mcpTokens.tokenHash, tokenHash))
        .limit(1);

      const row = rows[0];
      if (!row) return null;
      if (isExpired(row.expiresAt)) {
        await db.delete(schema.mcpTokens).where(eq(schema.mcpTokens.id, row.id));
        return null;
      }

      const userRows = await db
        .select({
          id: schema.user.id,
          name: schema.user.name,
          email: schema.user.email,
        })
        .from(schema.user)
        .where(eq(schema.user.id, row.userId))
        .limit(1);

      const dbUser = userRows[0];
      if (!dbUser) {
        return null;
      }

      let parsedScopes;
      try {
        parsedScopes = mcpTokenScopeSchema.safeParse(JSON.parse(row.scopesJson));
      } catch {
        return null;
      }
      if (!parsedScopes.success) {
        return null;
      }

      // Batch last_used_at updates asynchronously so read-only MCP calls never incur a synchronous DB write/fsync.
      scheduleLastUsedTouch(row.id);

      return {
        userId: row.userId,
        isAdmin: false,
        userName: dbUser.name,
        userEmail: dbUser.email,
        authType: "mcp-token",
        actorType: "agent",
        tokenId: row.id,
        tokenName: row.name,
        tokenExpiresAt: row.expiresAt,
        tokenScopes: {
          spaceIds: parsedScopes.data.spaceIds,
          permission: parsedScopes.data.permission,
          ...(parsedScopes.data.toolGroups ? { toolGroups: parsedScopes.data.toolGroups } : {}),
        },
      };
    },

    flushLastUsed,
  };
}

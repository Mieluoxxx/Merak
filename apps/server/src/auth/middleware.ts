import type { SpaceMemberRole } from "@merak/shared";
import { and, eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import * as schema from "../db/schema.js";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "../services/errors.js";
import type { AuthContext, McpTokenService } from "../services/types.js";
import type { AuthInstance, MerakDb } from "./index.js";
import { verifyWsTicket } from "./ws-ticket.js";

export interface AuthMiddlewareDeps {
  auth: AuthInstance;
  mcpTokens: McpTokenService;
  db: MerakDb;
}

export interface AuthEnv {
  Variables: {
    auth: AuthContext;
  };
}

type SpaceRow = typeof schema.spaces.$inferSelect;

const SPACE_ROLE_RANK: Record<SpaceMemberRole, number> = {
  viewer: 1,
  editor: 2,
  owner: 3,
};

export function hasMinSpaceRole(
  role: SpaceMemberRole,
  minRole: SpaceMemberRole,
): boolean {
  return SPACE_ROLE_RANK[role] >= SPACE_ROLE_RANK[minRole];
}

export function canAccessSpace(ctx: AuthContext, spaceId: string): boolean {
  if (ctx.authType !== "mcp-token" || !ctx.tokenScopes) {
    return true;
  }
  if (ctx.tokenScopes.spaceIds === "*") {
    return true;
  }
  return ctx.tokenScopes.spaceIds.includes(spaceId);
}

export function requireSpaceAccess(ctx: AuthContext, spaceId: string): void {
  if (!canAccessSpace(ctx, spaceId)) {
    throw new ForbiddenError("Token does not have access to this space");
  }
}

export function requireWritePermission(ctx: AuthContext): void {
  if (ctx.authType === "mcp-token" && ctx.tokenScopes?.permission !== "write") {
    throw new ForbiddenError("Token does not have write permission");
  }
}

export async function getSpaceMembership(
  db: MerakDb,
  userId: string,
  spaceId: string,
): Promise<SpaceMemberRole | null> {
  const rows = await db
    .select({ role: schema.spaceMembers.role })
    .from(schema.spaceMembers)
    .where(
      and(
        eq(schema.spaceMembers.spaceId, spaceId),
        eq(schema.spaceMembers.userId, userId),
      ),
    )
    .limit(1);
  return (rows[0]?.role as SpaceMemberRole | undefined) ?? null;
}

export async function getSpaceMemberUserIds(
  db: MerakDb,
  spaceId: string,
): Promise<string[]> {
  const rows = await db
    .select({ userId: schema.spaceMembers.userId })
    .from(schema.spaceMembers)
    .where(eq(schema.spaceMembers.spaceId, spaceId));
  return rows.map((r) => r.userId);
}

export async function assertSpaceRole(
  db: MerakDb,
  ctx: AuthContext,
  spaceId: string,
  minRole: SpaceMemberRole,
  opts?: { skipTokenWriteCheck?: boolean },
): Promise<{ space: SpaceRow; role: SpaceMemberRole }> {
  const rows = await db
    .select({
      space: schema.spaces,
      role: schema.spaceMembers.role,
    })
    .from(schema.spaces)
    .innerJoin(
      schema.spaceMembers,
      and(
        eq(schema.spaceMembers.spaceId, schema.spaces.id),
        eq(schema.spaceMembers.userId, ctx.userId),
      ),
    )
    .where(eq(schema.spaces.id, spaceId))
    .limit(1);

  const match = rows[0];
  if (!match) {
    throw new NotFoundError("Project not found");
  }

  requireSpaceAccess(ctx, match.space.id);

  const role = match.role as SpaceMemberRole;
  if (!hasMinSpaceRole(role, minRole)) {
    throw new ForbiddenError(
      minRole === "owner"
        ? "Only the project owner can perform this action"
        : "You do not have edit permission in this project",
    );
  }

  if (minRole !== "viewer" && !opts?.skipTokenWriteCheck) {
    requireWritePermission(ctx);
  }

  return { space: match.space, role };
}

function extractBearerToken(headers: Headers): string | null {
  const header = headers.get("authorization");
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

export async function resolveAuthFromHeaders(
  headers: Headers,
  deps: AuthMiddlewareDeps,
  opts?: { queryToken?: string | null; wsTicket?: string | null },
): Promise<AuthContext | null> {
  const bearerToken = extractBearerToken(headers);
  if (bearerToken) {
    if (bearerToken.startsWith("mrk_")) {
      return deps.mcpTokens.verifyRawToken(bearerToken);
    }
    return null;
  }

  if (opts?.wsTicket && opts.wsTicket.startsWith("wst_")) {
    return verifyWsTicket(opts.wsTicket);
  }

  if (opts?.queryToken && opts.queryToken.startsWith("mrk_")) {
    return deps.mcpTokens.verifyRawToken(opts.queryToken);
  }

  const sessionResult = await deps.auth.api.getSession({ headers });
  if (!sessionResult?.user || !sessionResult.session) {
    return null;
  }

  const userId = sessionResult.user.id;
  const userRows = await deps.db
    .select({
      isAdmin: schema.user.isAdmin,
      name: schema.user.name,
      email: schema.user.email,
    })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);

  const dbUser = userRows[0];
  if (!dbUser) {
    return null;
  }

  return {
    userId,
    isAdmin: Boolean(dbUser.isAdmin),
    userName: dbUser.name ?? sessionResult.user.name,
    userEmail: dbUser.email ?? sessionResult.user.email,
    authType: "session",
    actorType: "human",
  };
}

export function createAuthMiddleware(deps: AuthMiddlewareDeps): MiddlewareHandler {
  return async (c, next) => {
    const ctx = await resolveAuthFromHeaders(c.req.raw.headers, deps);
    if (!ctx) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    c.set("auth", ctx);
    await next();
  };
}

export function getAuthContext(c: Context): AuthContext {
  const ctx = c.get("auth") as AuthContext | undefined;
  if (!ctx) {
    throw new UnauthorizedError("Unauthorized");
  }
  return ctx;
}

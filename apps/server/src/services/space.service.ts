import {
  type AddSpaceMemberInput,
  type CreateSpaceInput,
  rankAfter,
  type SpaceDto,
  type SpaceMemberDto,
  type SpaceMemberRole,
  type SpaceVisibility,
  type UpdateSpaceInput,
  type UpdateSpaceMemberInput,
  type UserSearchResultDto,
} from "@merak/shared";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { MerakDb } from "../auth/index.js";
import {
  assertSpaceRole,
  canAccessSpace,
  getSpaceMemberUserIds,
  requireSpaceAccess,
  requireWritePermission,
} from "../auth/middleware.js";
import * as schema from "../db/schema.js";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "./errors.js";
import type {
  AuthContext,
  RealtimeBroadcaster,
  SearchService,
  SpaceService,
} from "./types.js";

type SpaceRow = typeof schema.spaces.$inferSelect;

function toSpaceDto(
  row: SpaceRow,
  myRole: SpaceMemberRole,
  memberCount: number,
): SpaceDto {
  return {
    id: row.id,
    visibility: row.visibility,
    ownerUserId: row.ownerUserId,
    slug: row.slug,
    name: row.name,
    icon: row.icon,
    description: row.description,
    sortOrder: row.sortOrder,
    myRole,
    memberCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function slugifyName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "project";
}

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

function assertHumanSession(ctx: AuthContext, message: string): void {
  if (ctx.authType === "mcp-token") {
    throw new ForbiddenError(message);
  }
}

export interface SpaceServiceDeps {
  db: MerakDb;
  search: SearchService;
  realtime: RealtimeBroadcaster;
}

export function createSpaceService(deps: SpaceServiceDeps): SpaceService {
  const { db, search, realtime } = deps;

  async function countMembersBySpaceIds(spaceIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (spaceIds.length === 0) return counts;

    const rows = await db
      .select({
        spaceId: schema.spaceMembers.spaceId,
        count: sql<number>`count(*)`,
      })
      .from(schema.spaceMembers)
      .where(inArray(schema.spaceMembers.spaceId, spaceIds))
      .groupBy(schema.spaceMembers.spaceId);

    for (const row of rows) {
      counts.set(row.spaceId, Number(row.count));
    }
    return counts;
  }

  async function getHydratedMember(
    spaceId: string,
    userId: string,
  ): Promise<SpaceMemberDto | null> {
    const rows = await db
      .select({
        spaceId: schema.spaceMembers.spaceId,
        userId: schema.spaceMembers.userId,
        role: schema.spaceMembers.role,
        createdAt: schema.spaceMembers.createdAt,
        name: schema.user.name,
        email: schema.user.email,
        image: schema.user.image,
      })
      .from(schema.spaceMembers)
      .innerJoin(schema.user, eq(schema.spaceMembers.userId, schema.user.id))
      .where(
        and(
          eq(schema.spaceMembers.spaceId, spaceId),
          eq(schema.spaceMembers.userId, userId),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) return null;
    return {
      spaceId: row.spaceId,
      userId: row.userId,
      name: row.name,
      email: row.email,
      image: row.image ?? null,
      role: row.role as SpaceMemberRole,
      createdAt: row.createdAt,
    };
  }

  return {
    async listSpaces(ctx: AuthContext, visibility?: SpaceVisibility): Promise<SpaceDto[]> {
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
        .where(visibility ? eq(schema.spaces.visibility, visibility) : undefined)
        .orderBy(asc(schema.spaces.sortOrder), asc(schema.spaces.createdAt));

      const accessible = rows.filter((r) => canAccessSpace(ctx, r.space.id));
      const counts = await countMembersBySpaceIds(accessible.map((r) => r.space.id));

      return accessible.map((r) =>
        toSpaceDto(
          r.space,
          r.role as SpaceMemberRole,
          counts.get(r.space.id) ?? 1,
        ),
      );
    },

    async getSpace(ctx: AuthContext, spaceId: string): Promise<SpaceDto | null> {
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
      if (!match) return null;

      requireSpaceAccess(ctx, match.space.id);
      const counts = await countMembersBySpaceIds([match.space.id]);
      return toSpaceDto(
        match.space,
        match.role as SpaceMemberRole,
        counts.get(match.space.id) ?? 1,
      );
    },

    async createSpace(
      ctx: AuthContext,
      input: CreateSpaceInput,
    ): Promise<SpaceDto> {
      requireWritePermission(ctx);
      if (
        ctx.authType === "mcp-token" &&
        ctx.tokenScopes &&
        ctx.tokenScopes.spaceIds !== "*"
      ) {
        throw new ForbiddenError("Space-scoped token cannot create projects");
      }

      const explicitSlug = input.slug?.trim();
      let slug = explicitSlug || slugifyName(input.name);

      const existing = await db
        .select({ id: schema.spaces.id })
        .from(schema.spaces)
        .where(
          and(eq(schema.spaces.ownerUserId, ctx.userId), eq(schema.spaces.slug, slug)),
        )
        .limit(1);

      if (existing.length > 0) {
        if (explicitSlug) {
          throw new ConflictError(`Project with slug "${slug}" already exists`);
        }
        slug = `${slug}-${nanoid(5).toLowerCase()}`;
      }

      const lastSpaces = await db
        .select({ sortOrder: schema.spaces.sortOrder })
        .from(schema.spaces)
        .innerJoin(
          schema.spaceMembers,
          and(
            eq(schema.spaceMembers.spaceId, schema.spaces.id),
            eq(schema.spaceMembers.userId, ctx.userId),
          ),
        )
        .where(eq(schema.spaces.visibility, input.visibility))
        .orderBy(desc(schema.spaces.sortOrder))
        .limit(1);

      const sortOrder = rankAfter(lastSpaces[0]?.sortOrder ?? null);
      const now = new Date().toISOString();
      const row: SpaceRow = {
        id: `spc_${nanoid(16)}`,
        visibility: input.visibility,
        ownerUserId: ctx.userId,
        slug,
        name: input.name,
        icon: input.icon ?? null,
        description: input.description ?? null,
        sortOrder,
        createdAt: now,
        updatedAt: now,
      };

      await db.insert(schema.spaces).values(row);
      await db.insert(schema.spaceMembers).values({
        spaceId: row.id,
        userId: ctx.userId,
        role: "owner",
        createdAt: now,
      });

      realtime.publish(
        {
          type: "space.changed",
          spaceId: row.id,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds: [ctx.userId] },
      );

      return toSpaceDto(row, "owner", 1);
    },

    async updateSpace(
      ctx: AuthContext,
      spaceId: string,
      input: UpdateSpaceInput,
    ): Promise<SpaceDto> {
      const { space: existing } = await assertSpaceRole(db, ctx, spaceId, "owner");

      const previousMemberIds = await getSpaceMemberUserIds(db, spaceId);
      const nextVisibility = input.visibility ?? existing.visibility;
      let nextName = existing.name;
      if (input.name !== undefined) {
        const trimmedName = input.name.trim();
        if (!trimmedName) {
          throw new BadRequestError("Project name cannot be empty");
        }
        if (trimmedName.length > 120) {
          throw new BadRequestError("Project name must be 120 characters or fewer");
        }
        nextName = trimmedName;
      }
      const now = new Date().toISOString();

      const updated: SpaceRow = {
        ...existing,
        visibility: nextVisibility,
        name: nextName,
        icon: input.icon !== undefined ? input.icon : existing.icon,
        description:
          input.description !== undefined ? input.description : existing.description,
        sortOrder: input.sortOrder ?? existing.sortOrder,
        updatedAt: now,
      };

      await db
        .update(schema.spaces)
        .set({
          visibility: updated.visibility,
          name: updated.name,
          icon: updated.icon,
          description: updated.description,
          sortOrder: updated.sortOrder,
          updatedAt: updated.updatedAt,
        })
        .where(eq(schema.spaces.id, spaceId));

      let memberCount = previousMemberIds.length;
      if (existing.visibility === "shared" && nextVisibility === "private") {
        // Moving back to Private removes all non-owner collaborators and revokes active WS subscriptions.
        await db
          .delete(schema.spaceMembers)
          .where(
            and(
              eq(schema.spaceMembers.spaceId, spaceId),
              ne(schema.spaceMembers.userId, existing.ownerUserId),
            ),
          );
        await db
          .delete(schema.inviteCodes)
          .where(eq(schema.inviteCodes.grantSpaceId, spaceId));
        for (const uid of previousMemberIds) {
          if (uid !== existing.ownerUserId) {
            realtime.revokeSpaceSubscription?.(uid, spaceId);
          }
        }
        memberCount = 1;
      }

      realtime.publish(
        {
          type: "space.changed",
          spaceId,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds: previousMemberIds },
      );

      return toSpaceDto(updated, "owner", memberCount);
    },

    async deleteSpace(ctx: AuthContext, spaceId: string): Promise<void> {
      await assertSpaceRole(db, ctx, spaceId, "owner");

      const memberIds = await getSpaceMemberUserIds(db, spaceId);
      const nodeRows = await db
        .select({ id: schema.nodes.id })
        .from(schema.nodes)
        .where(eq(schema.nodes.spaceId, spaceId));

      await db.delete(schema.spaces).where(eq(schema.spaces.id, spaceId));

      for (const n of nodeRows) {
        await search.removeNode(n.id);
      }

      for (const uid of memberIds) {
        realtime.revokeSpaceSubscription?.(uid, spaceId);
      }

      realtime.publish(
        {
          type: "space.changed",
          spaceId,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds: memberIds },
      );
    },

    async listMembers(ctx: AuthContext, spaceId: string): Promise<SpaceMemberDto[]> {
      await assertSpaceRole(db, ctx, spaceId, "viewer");

      const rows = await db
        .select({
          spaceId: schema.spaceMembers.spaceId,
          userId: schema.spaceMembers.userId,
          role: schema.spaceMembers.role,
          createdAt: schema.spaceMembers.createdAt,
          name: schema.user.name,
          email: schema.user.email,
          image: schema.user.image,
        })
        .from(schema.spaceMembers)
        .innerJoin(schema.user, eq(schema.spaceMembers.userId, schema.user.id))
        .where(eq(schema.spaceMembers.spaceId, spaceId))
        .orderBy(asc(schema.spaceMembers.createdAt));

      const roleOrder: Record<SpaceMemberRole, number> = {
        owner: 0,
        editor: 1,
        viewer: 2,
      };

      return rows
        .map((row) => ({
          spaceId: row.spaceId,
          userId: row.userId,
          name: row.name,
          email: row.email,
          image: row.image ?? null,
          role: row.role as SpaceMemberRole,
          createdAt: row.createdAt,
        }))
        .sort((a, b) => roleOrder[a.role] - roleOrder[b.role]);
    },

    async addMember(
      ctx: AuthContext,
      spaceId: string,
      input: AddSpaceMemberInput,
    ): Promise<SpaceMemberDto> {
      assertHumanSession(ctx, "MCP tokens cannot manage project members");
      const { space } = await assertSpaceRole(db, ctx, spaceId, "owner");

      let targetUser: { id: string } | undefined;
      if (input.userId) {
        const rows = await db
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(eq(schema.user.id, input.userId))
          .limit(1);
        targetUser = rows[0];
      } else if (input.email) {
        const normalizedEmail = input.email.trim().toLowerCase();
        const rows = await db
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(sql`LOWER(${schema.user.email}) = ${normalizedEmail}`)
          .limit(1);
        targetUser = rows[0];
      }

      if (!targetUser) {
        throw new NotFoundError("No user found with that account");
      }

      if (targetUser.id === space.ownerUserId) {
        throw new BadRequestError("Project owner is already a member");
      }

      const existing = await db
        .select({ userId: schema.spaceMembers.userId })
        .from(schema.spaceMembers)
        .where(
          and(
            eq(schema.spaceMembers.spaceId, spaceId),
            eq(schema.spaceMembers.userId, targetUser.id),
          ),
        )
        .limit(1);

      if (existing.length > 0) {
        throw new ConflictError("User is already a member of this project");
      }

      const now = new Date().toISOString();
      await db.insert(schema.spaceMembers).values({
        spaceId,
        userId: targetUser.id,
        role: input.role,
        createdAt: now,
      });

      // Adding a collaborator to a private project automatically promotes it to shared.
      if (space.visibility !== "shared") {
        await db
          .update(schema.spaces)
          .set({ visibility: "shared", updatedAt: now })
          .where(eq(schema.spaces.id, spaceId));
      }

      const memberIds = await getSpaceMemberUserIds(db, spaceId);
      realtime.publish(
        {
          type: "space.changed",
          spaceId,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds: memberIds },
      );

      const hydrated = await getHydratedMember(spaceId, targetUser.id);
      if (!hydrated) {
        throw new NotFoundError("Member not found");
      }
      return hydrated;
    },

    async updateMemberRole(
      ctx: AuthContext,
      spaceId: string,
      targetUserId: string,
      input: UpdateSpaceMemberInput,
    ): Promise<SpaceMemberDto> {
      assertHumanSession(ctx, "MCP tokens cannot manage project members");
      const { space } = await assertSpaceRole(db, ctx, spaceId, "owner");

      if (targetUserId === space.ownerUserId) {
        throw new BadRequestError("Cannot change the project owner's role");
      }

      const existing = await db
        .select({ userId: schema.spaceMembers.userId })
        .from(schema.spaceMembers)
        .where(
          and(
            eq(schema.spaceMembers.spaceId, spaceId),
            eq(schema.spaceMembers.userId, targetUserId),
          ),
        )
        .limit(1);

      if (existing.length === 0) {
        throw new NotFoundError("Project member not found");
      }

      await db
        .update(schema.spaceMembers)
        .set({ role: input.role })
        .where(
          and(
            eq(schema.spaceMembers.spaceId, spaceId),
            eq(schema.spaceMembers.userId, targetUserId),
          ),
        );

      realtime.updateUserSpaceRole?.(targetUserId, spaceId, input.role);

      const memberIds = await getSpaceMemberUserIds(db, spaceId);
      realtime.publish(
        {
          type: "space.changed",
          spaceId,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds: memberIds },
      );

      const hydrated = await getHydratedMember(spaceId, targetUserId);
      if (!hydrated) {
        throw new NotFoundError("Project member not found");
      }
      return hydrated;
    },

    async removeMember(
      ctx: AuthContext,
      spaceId: string,
      targetUserId: string,
    ): Promise<void> {
      assertHumanSession(ctx, "MCP tokens cannot manage project members");

      const isSelfLeave = targetUserId === ctx.userId;
      const { space, role } = await assertSpaceRole(
        db,
        ctx,
        spaceId,
        isSelfLeave ? "viewer" : "owner",
        { skipTokenWriteCheck: true },
      );

      if (targetUserId === space.ownerUserId) {
        throw new BadRequestError(
          isSelfLeave
            ? "Project owner cannot leave their own project. Delete the project instead."
            : "Cannot remove the project owner",
        );
      }

      if (!isSelfLeave && role !== "owner") {
        throw new ForbiddenError("Only the project owner can remove members");
      }

      const previousMemberIds = await getSpaceMemberUserIds(db, spaceId);
      if (!previousMemberIds.includes(targetUserId)) {
        throw new NotFoundError("Project member not found");
      }

      await db
        .delete(schema.spaceMembers)
        .where(
          and(
            eq(schema.spaceMembers.spaceId, spaceId),
            eq(schema.spaceMembers.userId, targetUserId),
          ),
        );

      realtime.revokeSpaceSubscription?.(targetUserId, spaceId);

      realtime.publish(
        {
          type: "space.changed",
          spaceId,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds: previousMemberIds },
      );
    },

    async searchUsers(ctx: AuthContext, query: string): Promise<UserSearchResultDto[]> {
      assertHumanSession(ctx, "MCP tokens cannot search users");
      const trimmed = query.trim().toLowerCase();

      const pattern = `%${escapeLike(trimmed)}%`;
      const rows = await db
        .select({
          id: schema.user.id,
          name: schema.user.name,
          email: schema.user.email,
          image: schema.user.image,
        })
        .from(schema.user)
        .where(
          trimmed
            ? and(
                ne(schema.user.id, ctx.userId),
                sql`(LOWER(${schema.user.email}) LIKE ${pattern} ESCAPE '\\' OR LOWER(${schema.user.name}) LIKE ${pattern} ESCAPE '\\')`,
              )
            : ne(schema.user.id, ctx.userId),
        )
        .orderBy(asc(schema.user.name), asc(schema.user.email))
        .limit(12);

      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        image: r.image ?? null,
      }));
    },
  };
}

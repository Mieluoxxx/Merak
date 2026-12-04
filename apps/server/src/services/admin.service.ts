import crypto from "node:crypto";
import {
  type AdminSettingsDto,
  type AssignableSpaceMemberRole,
  type CreateInviteCodeInput,
  type CreateSpaceInviteCodeInput,
  type InviteCodeDto,
  type InviteGrantRole,
  type PublicAuthConfigDto,
  type RedeemInviteCodeResult,
  type RegistrationMode,
  registrationModeSchema,
  type SpaceMemberRole,
} from "@merak/shared";
import type Database from "better-sqlite3";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type pg from "pg";
import type { MerakDb } from "../auth/index.js";
import {
  assertSpaceRole,
  getSpaceMemberUserIds,
} from "../auth/middleware.js";
import * as schema from "../db/schema.js";
import { env } from "../env.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "./errors.js";
import type {
  AdminService,
  AuthContext,
  RealtimeBroadcaster,
  ReservedInviteGrant,
} from "./types.js";

const INVITE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const REGISTRATION_MODE_KEY = "registration_mode";

function generateReadableInviteCode(): string {
  const chars: string[] = [];
  for (let i = 0; i < 8; i++) {
    chars.push(INVITE_CODE_ALPHABET[crypto.randomInt(INVITE_CODE_ALPHABET.length)]!);
  }
  return `MRK-${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

function assertInstanceAdmin(ctx: AuthContext): void {
  if (ctx.authType === "mcp-token") {
    throw new ForbiddenError("MCP tokens cannot access instance administration");
  }
  if (!ctx.isAdmin) {
    throw new ForbiddenError("Administrator privileges are required");
  }
}

export interface AdminServiceDeps {
  db: MerakDb;
  sqlite?: InstanceType<typeof Database> | null;
  pgPool?: pg.Pool | null;
  realtime?: RealtimeBroadcaster;
}

export function createAdminService(deps: AdminServiceDeps): AdminService {
  const { db, sqlite, pgPool, realtime } = deps;

  async function readRegistrationSetting(): Promise<{
    mode: RegistrationMode;
    updatedAt: string | null;
  }> {
    const rows = await db
      .select({
        value: schema.appSettings.value,
        updatedAt: schema.appSettings.updatedAt,
      })
      .from(schema.appSettings)
      .where(eq(schema.appSettings.key, REGISTRATION_MODE_KEY))
      .limit(1);

    const row = rows[0];
    const parsed = registrationModeSchema.safeParse(row?.value);
    return {
      mode: parsed.success ? parsed.data : env.DEFAULT_REGISTRATION_MODE,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async function countUsers(): Promise<number> {
    const rows = await db
      .select({ count: sql<number>`count(*)` })
      .from(schema.user);
    return Number(rows[0]?.count ?? 0);
  }

  async function hydrateInviteRows(
    rows: Array<typeof schema.inviteCodes.$inferSelect>,
  ): Promise<InviteCodeDto[]> {
    if (rows.length === 0) return [];

    const spaceIds = [...new Set(rows.map((r) => r.grantSpaceId).filter(Boolean) as string[])];
    const userIds = [...new Set(rows.map((r) => r.createdBy))];

    const spaceNames = new Map<string, string>();
    if (spaceIds.length > 0) {
      const spaceRows = await db
        .select({ id: schema.spaces.id, name: schema.spaces.name })
        .from(schema.spaces)
        .where(inArray(schema.spaces.id, spaceIds));
      for (const s of spaceRows) spaceNames.set(s.id, s.name);
    }

    const userNames = new Map<string, string>();
    if (userIds.length > 0) {
      const userRows = await db
        .select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
        .from(schema.user)
        .where(inArray(schema.user.id, userIds));
      for (const u of userRows) userNames.set(u.id, u.name || u.email);
    }

    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      note: row.note,
      grantSpaceId: row.grantSpaceId,
      grantSpaceName: row.grantSpaceId ? (spaceNames.get(row.grantSpaceId) ?? null) : null,
      grantRole: row.grantRole as InviteGrantRole,
      maxUses: row.maxUses,
      usedCount: row.usedCount,
      expiresAt: row.expiresAt,
      createdBy: row.createdBy,
      createdByName: userNames.get(row.createdBy) ?? null,
      createdAt: row.createdAt,
    }));
  }

  async function insertInviteCodeRow(
    ctx: AuthContext,
    params: {
      note: string | null;
      grantSpaceId: string | null;
      grantSpaceName: string | null;
      grantRole: AssignableSpaceMemberRole;
      maxUses: number;
      expiresInHours: number | null | undefined;
    },
  ): Promise<InviteCodeDto> {
    const expiresAt =
      params.expiresInHours != null
        ? new Date(Date.now() + params.expiresInHours * 60 * 60 * 1000).toISOString()
        : null;

    const now = new Date().toISOString();
    const id = `inv_${nanoid(16)}`;
    let code = generateReadableInviteCode();

    for (let attempt = 0; attempt < 5; attempt++) {
      const collision = await db
        .select({ id: schema.inviteCodes.id })
        .from(schema.inviteCodes)
        .where(eq(schema.inviteCodes.code, code))
        .limit(1);
      if (collision.length === 0) break;
      code = generateReadableInviteCode();
    }

    const row = {
      id,
      code,
      note: params.note,
      grantSpaceId: params.grantSpaceId,
      grantRole: params.grantRole,
      maxUses: params.maxUses,
      usedCount: 0,
      expiresAt,
      createdBy: ctx.userId,
      createdAt: now,
    };

    await db.insert(schema.inviteCodes).values(row);

    return {
      ...row,
      grantSpaceName: params.grantSpaceName,
      createdByName: ctx.userName ?? null,
    };
  }

  async function reserveInviteCodeInternal(
    rawCode: string,
  ): Promise<ReservedInviteGrant | null> {
    const normalized = rawCode.trim().toUpperCase();
    if (!normalized) return null;

    if (pgPool) {
      const nowIso = new Date().toISOString();
      const res = await pgPool.query<{
        id: string;
        grantSpaceId: string | null;
        grantRole: AssignableSpaceMemberRole;
      }>(
        `UPDATE invite_codes
         SET used_count = used_count + 1
         WHERE UPPER(code) = $1
           AND used_count < max_uses
           AND (expires_at IS NULL OR expires_at > $2)
         RETURNING id, grant_space_id AS "grantSpaceId", grant_role AS "grantRole"`,
        [normalized, nowIso],
      );
      const updated = res.rows[0];
      if (!updated) return null;
      return {
        inviteId: updated.id,
        grantSpaceId: updated.grantSpaceId,
        grantRole: updated.grantRole,
      };
    }

    if (sqlite) {
      const reserveTx = sqlite.transaction((): ReservedInviteGrant | null => {
        const candidate = sqlite
          .prepare(
            `SELECT id, grant_space_id AS grantSpaceId, grant_role AS grantRole,
                    max_uses AS maxUses, used_count AS usedCount, expires_at AS expiresAt
             FROM invite_codes
             WHERE UPPER(code) = ?
             LIMIT 1`,
          )
          .get(normalized) as
          | {
              id: string;
              grantSpaceId: string | null;
              grantRole: AssignableSpaceMemberRole;
              maxUses: number;
              usedCount: number;
              expiresAt: string | null;
            }
          | undefined;

        if (!candidate) return null;
        if (candidate.usedCount >= candidate.maxUses) return null;
        if (candidate.expiresAt) {
          const expMs = Date.parse(candidate.expiresAt);
          if (Number.isNaN(expMs) || expMs <= Date.now()) {
            return null;
          }
        }

        const result = sqlite
          .prepare(
            `UPDATE invite_codes
             SET used_count = used_count + 1
             WHERE id = ? AND used_count < max_uses`,
          )
          .run(candidate.id);

        if (result.changes !== 1) return null;

        return {
          inviteId: candidate.id,
          grantSpaceId: candidate.grantSpaceId,
          grantRole: candidate.grantRole,
        };
      });

      return reserveTx();
    }

    return null;
  }

  async function releaseInviteCodeInternal(inviteId: string): Promise<void> {
    await db
      .update(schema.inviteCodes)
      .set({
        usedCount: sql`CASE WHEN ${schema.inviteCodes.usedCount} > 0 THEN ${schema.inviteCodes.usedCount} - 1 ELSE 0 END`,
      })
      .where(eq(schema.inviteCodes.id, inviteId));
  }

  return {
    async getPublicAuthConfig(): Promise<PublicAuthConfigDto> {
      const [{ mode }, userCount] = await Promise.all([
        readRegistrationSetting(),
        countUsers(),
      ]);
      return {
        mode,
        bootstrapRequired: userCount === 0,
      };
    },

    async getAdminSettings(ctx: AuthContext): Promise<AdminSettingsDto> {
      assertInstanceAdmin(ctx);
      const [{ mode, updatedAt }, userCount] = await Promise.all([
        readRegistrationSetting(),
        countUsers(),
      ]);
      return {
        registrationMode: mode,
        userCount,
        updatedAt,
      };
    },

    async updateRegistrationMode(
      ctx: AuthContext,
      mode: RegistrationMode,
    ): Promise<AdminSettingsDto> {
      assertInstanceAdmin(ctx);
      const now = new Date().toISOString();
      await db
        .insert(schema.appSettings)
        .values({
          key: REGISTRATION_MODE_KEY,
          value: mode,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.appSettings.key,
          set: {
            value: mode,
            updatedAt: now,
          },
        });

      return {
        registrationMode: mode,
        userCount: await countUsers(),
        updatedAt: now,
      };
    },

    async listInviteCodes(ctx: AuthContext): Promise<InviteCodeDto[]> {
      assertInstanceAdmin(ctx);

      const rows = await db
        .select()
        .from(schema.inviteCodes)
        .orderBy(desc(schema.inviteCodes.createdAt));

      return hydrateInviteRows(rows);
    },

    async createInviteCode(
      ctx: AuthContext,
      input: CreateInviteCodeInput,
    ): Promise<InviteCodeDto> {
      assertInstanceAdmin(ctx);

      let grantSpaceId: string | null = null;
      let grantSpaceName: string | null = null;

      if (input.grantSpaceId) {
        const { space } = await assertSpaceRole(db, ctx, input.grantSpaceId, "owner");
        grantSpaceId = space.id;
        grantSpaceName = space.name;
      }

      return insertInviteCodeRow(ctx, {
        note: input.note?.trim() || null,
        grantSpaceId,
        grantSpaceName,
        grantRole: input.grantRole,
        maxUses: input.maxUses,
        expiresInHours: input.expiresInHours,
      });
    },

    async deleteInviteCode(ctx: AuthContext, inviteId: string): Promise<void> {
      assertInstanceAdmin(ctx);
      const existing = await db
        .select({ id: schema.inviteCodes.id })
        .from(schema.inviteCodes)
        .where(eq(schema.inviteCodes.id, inviteId))
        .limit(1);

      if (existing.length === 0) {
        throw new NotFoundError("Invite code not found");
      }

      await db.delete(schema.inviteCodes).where(eq(schema.inviteCodes.id, inviteId));
    },

    async listSpaceInviteCodes(
      ctx: AuthContext,
      spaceId: string,
    ): Promise<InviteCodeDto[]> {
      if (ctx.authType === "mcp-token") {
        throw new ForbiddenError("MCP tokens cannot view project invite codes");
      }
      await assertSpaceRole(db, ctx, spaceId, "owner");

      const rows = await db
        .select()
        .from(schema.inviteCodes)
        .where(eq(schema.inviteCodes.grantSpaceId, spaceId))
        .orderBy(desc(schema.inviteCodes.createdAt));

      return hydrateInviteRows(rows);
    },

    async createSpaceInviteCode(
      ctx: AuthContext,
      spaceId: string,
      input: CreateSpaceInviteCodeInput,
    ): Promise<InviteCodeDto> {
      if (ctx.authType === "mcp-token") {
        throw new ForbiddenError("MCP tokens cannot create project invite codes");
      }
      const { space } = await assertSpaceRole(db, ctx, spaceId, "owner");

      return insertInviteCodeRow(ctx, {
        note: input.note?.trim() || null,
        grantSpaceId: space.id,
        grantSpaceName: space.name,
        grantRole: input.grantRole,
        maxUses: input.maxUses,
        expiresInHours: input.expiresInHours,
      });
    },

    async deleteSpaceInviteCode(
      ctx: AuthContext,
      spaceId: string,
      inviteId: string,
    ): Promise<void> {
      if (ctx.authType === "mcp-token") {
        throw new ForbiddenError("MCP tokens cannot delete project invite codes");
      }
      await assertSpaceRole(db, ctx, spaceId, "owner");

      const existing = await db
        .select({ id: schema.inviteCodes.id })
        .from(schema.inviteCodes)
        .where(
          and(
            eq(schema.inviteCodes.id, inviteId),
            eq(schema.inviteCodes.grantSpaceId, spaceId),
          ),
        )
        .limit(1);

      if (existing.length === 0) {
        throw new NotFoundError("Invite code not found");
      }

      await db.delete(schema.inviteCodes).where(eq(schema.inviteCodes.id, inviteId));
    },

    async redeemInviteCode(
      ctx: AuthContext,
      rawCode: string,
    ): Promise<RedeemInviteCodeResult> {
      if (ctx.authType === "mcp-token") {
        throw new ForbiddenError("MCP tokens cannot redeem invite codes");
      }
      const normalized = rawCode.trim().toUpperCase();
      if (!normalized) {
        throw new BadRequestError("Invite code is required");
      }

      const candidateRows = await db
        .select()
        .from(schema.inviteCodes)
        .where(sql`UPPER(${schema.inviteCodes.code}) = ${normalized}`)
        .limit(1);

      const candidate = candidateRows[0];
      if (!candidate) {
        throw new NotFoundError("Invite code is invalid or no longer exists");
      }

      if (!candidate.grantSpaceId) {
        throw new BadRequestError(
          "This invite code is only for new account registration",
        );
      }

      const spaceRows = await db
        .select({
          id: schema.spaces.id,
          name: schema.spaces.name,
          visibility: schema.spaces.visibility,
        })
        .from(schema.spaces)
        .where(eq(schema.spaces.id, candidate.grantSpaceId))
        .limit(1);

      const targetSpace = spaceRows[0];
      if (!targetSpace) {
        throw new NotFoundError("Target project no longer exists");
      }

      // If the user is already a member, return immediately without consuming a use.
      const existingMembership = await db
        .select({ role: schema.spaceMembers.role })
        .from(schema.spaceMembers)
        .where(
          and(
            eq(schema.spaceMembers.spaceId, targetSpace.id),
            eq(schema.spaceMembers.userId, ctx.userId),
          ),
        )
        .limit(1);

      if (existingMembership[0]) {
        return {
          spaceId: targetSpace.id,
          spaceName: targetSpace.name,
          role: existingMembership[0].role as SpaceMemberRole,
          alreadyMember: true,
        };
      }

      const reserved = await reserveInviteCodeInternal(normalized);
      if (!reserved || !reserved.grantSpaceId) {
        throw new BadRequestError(
          "Invite code is invalid, expired, or has reached its usage limit",
        );
      }

      const now = new Date().toISOString();
      try {
        await db
          .insert(schema.spaceMembers)
          .values({
            spaceId: targetSpace.id,
            userId: ctx.userId,
            role: reserved.grantRole,
            createdAt: now,
          })
          .onConflictDoNothing();

        if (targetSpace.visibility !== "shared") {
          await db
            .update(schema.spaces)
            .set({ visibility: "shared", updatedAt: now })
            .where(eq(schema.spaces.id, targetSpace.id));
        }
      } catch (err) {
        await releaseInviteCodeInternal(reserved.inviteId);
        throw err;
      }

      const memberIds = await getSpaceMemberUserIds(db, targetSpace.id);
      realtime?.publish(
        {
          type: "space.changed",
          spaceId: targetSpace.id,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds: memberIds },
      );

      return {
        spaceId: targetSpace.id,
        spaceName: targetSpace.name,
        role: reserved.grantRole,
        alreadyMember: false,
      };
    },

    reserveInviteCode: reserveInviteCodeInternal,
    releaseInviteCode: releaseInviteCodeInternal,
  };
}

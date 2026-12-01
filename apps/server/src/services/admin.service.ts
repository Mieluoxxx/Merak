import crypto from "node:crypto";
import {
  type AdminSettingsDto,
  type CreateInviteCodeInput,
  type InviteCodeDto,
  type InviteGrantRole,
  type PublicAuthConfigDto,
  type RegistrationMode,
  registrationModeSchema,
} from "@merak/shared";
import type Database from "better-sqlite3";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type pg from "pg";
import type { MerakDb } from "../auth/index.js";
import * as schema from "../db/schema.js";
import { env } from "../env.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "./errors.js";
import type { AdminService, AuthContext, ReservedInviteGrant } from "./types.js";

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
}

export function createAdminService(deps: AdminServiceDeps): AdminService {
  const { db, sqlite, pgPool } = deps;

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

      if (rows.length === 0) return [];

      const orgIds = [...new Set(rows.map((r) => r.grantOrgId).filter(Boolean) as string[])];
      const userIds = [...new Set(rows.map((r) => r.createdBy))];

      const orgNames = new Map<string, string>();
      if (orgIds.length > 0) {
        const orgRows = await db
          .select({ id: schema.organization.id, name: schema.organization.name })
          .from(schema.organization)
          .where(inArray(schema.organization.id, orgIds));
        for (const o of orgRows) orgNames.set(o.id, o.name);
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
        grantOrgId: row.grantOrgId,
        grantOrgName: row.grantOrgId ? (orgNames.get(row.grantOrgId) ?? null) : null,
        grantRole: row.grantRole as InviteGrantRole,
        maxUses: row.maxUses,
        usedCount: row.usedCount,
        expiresAt: row.expiresAt,
        createdBy: row.createdBy,
        createdByName: userNames.get(row.createdBy) ?? null,
        createdAt: row.createdAt,
      }));
    },

    async createInviteCode(
      ctx: AuthContext,
      input: CreateInviteCodeInput,
    ): Promise<InviteCodeDto> {
      assertInstanceAdmin(ctx);

      let grantOrgId: string | null = null;
      let grantOrgName: string | null = null;

      if (input.grantToActiveOrg) {
        if (ctx.role !== "owner" && ctx.role !== "admin") {
          throw new ForbiddenError(
            "Only workspace owners or admins can create invites that grant membership to this workspace",
          );
        }
        const orgRows = await db
          .select({ id: schema.organization.id, name: schema.organization.name })
          .from(schema.organization)
          .where(eq(schema.organization.id, ctx.orgId))
          .limit(1);
        const org = orgRows[0];
        if (!org) {
          throw new BadRequestError("Active workspace not found");
        }
        grantOrgId = org.id;
        grantOrgName = org.name;
      }

      const expiresAt =
        input.expiresInHours != null
          ? new Date(Date.now() + input.expiresInHours * 60 * 60 * 1000).toISOString()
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
        note: input.note?.trim() || null,
        grantOrgId,
        grantRole: input.grantRole,
        maxUses: input.maxUses,
        usedCount: 0,
        expiresAt,
        createdBy: ctx.userId,
        createdAt: now,
      };

      await db.insert(schema.inviteCodes).values(row);

      return {
        ...row,
        grantOrgName,
        createdByName: ctx.userName ?? null,
      };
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

    async reserveInviteCode(rawCode: string): Promise<ReservedInviteGrant | null> {
      const normalized = rawCode.trim().toUpperCase();
      if (!normalized) return null;

      if (pgPool) {
        const nowIso = new Date().toISOString();
        const res = await pgPool.query<{
          id: string;
          grantOrgId: string | null;
          grantRole: "member" | "admin";
        }>(
          `UPDATE invite_codes
           SET used_count = used_count + 1
           WHERE UPPER(code) = $1
             AND used_count < max_uses
             AND (expires_at IS NULL OR expires_at > $2)
           RETURNING id, grant_org_id AS "grantOrgId", grant_role AS "grantRole"`,
          [normalized, nowIso],
        );
        const updated = res.rows[0];
        if (!updated) return null;
        return {
          inviteId: updated.id,
          grantOrgId: updated.grantOrgId,
          grantRole: updated.grantRole,
        };
      }

      if (sqlite) {
        const reserveTx = sqlite.transaction((): ReservedInviteGrant | null => {
          const candidate = sqlite
            .prepare(
              `SELECT id, grant_org_id AS grantOrgId, grant_role AS grantRole,
                      max_uses AS maxUses, used_count AS usedCount, expires_at AS expiresAt
               FROM invite_codes
               WHERE UPPER(code) = ?
               LIMIT 1`,
            )
            .get(normalized) as
            | {
                id: string;
                grantOrgId: string | null;
                grantRole: "member" | "admin";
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
            grantOrgId: candidate.grantOrgId,
            grantRole: candidate.grantRole,
          };
        });

        return reserveTx();
      }

      return null;
    },

    async releaseInviteCode(inviteId: string): Promise<void> {
      await db
        .update(schema.inviteCodes)
        .set({
          usedCount: sql`CASE WHEN ${schema.inviteCodes.usedCount} > 0 THEN ${schema.inviteCodes.usedCount} - 1 ELSE 0 END`,
        })
        .where(eq(schema.inviteCodes.id, inviteId));
    },
  };
}

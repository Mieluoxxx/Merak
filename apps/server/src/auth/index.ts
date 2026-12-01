import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { and, asc, eq, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, dbDialect } from "../db/client.js";
import * as schema from "../db/schema.js";
import { pgSchema, sqliteSchema } from "../db/schema.js";
import { env } from "../env.js";
import { signupContextStorage } from "./signup-context.js";

export type MerakDb = typeof db;

export interface CreateAuthOptions {
  secret?: string;
  baseURL?: string;
  trustedOrigins?: string[];
  dialect?: "sqlite" | "postgres";
}

function slugifyBase(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "workspace";
}

export function createAuth(dbInstance: MerakDb = db, options?: CreateAuthOptions) {
  const effectiveDialect = options?.dialect ?? dbDialect;
  const adapterProvider = effectiveDialect === "postgres" ? "pg" : "sqlite";
  const adapterSchema = effectiveDialect === "postgres" ? pgSchema : sqliteSchema;

  const customSessionCookieName = env.AUTH_COOKIE_NAME;
  const effectiveSameSite = env.AUTH_COOKIE_SAMESITE ?? "lax";
  const requireSecureCookie = env.USE_SECURE_COOKIES || effectiveSameSite === "none";

  return betterAuth({
    database: drizzleAdapter(dbInstance, {
      provider: adapterProvider,
      schema: adapterSchema,
    }),
    secret: options?.secret ?? env.BETTER_AUTH_SECRET,
    baseURL: options?.baseURL ?? env.BETTER_AUTH_URL,
    trustedOrigins: options?.trustedOrigins ?? [...env.CORS_ORIGINS],
    advanced: {
      // Keep exact `__session` name without `__Secure-` prefix when fronted by Firebase Hosting rewrites.
      useSecureCookies: customSessionCookieName ? false : requireSecureCookie,
      defaultCookieAttributes: {
        httpOnly: true,
        path: "/",
        secure: requireSecureCookie,
        sameSite: effectiveSameSite,
      },
      ...(customSessionCookieName
        ? {
            cookies: {
              session_token: {
                name: customSessionCookieName,
              },
            },
          }
        : {}),
      ipAddress: {
        ipAddressHeaders: ["x-merak-client-ip"],
      },
    },
    emailAndPassword: {
      enabled: true,
    },
    plugins: [
      organization({
        allowUserToCreateOrganization: true,
        creatorRole: "owner",
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          after: async (createdUser) => {
            const signupCtx = signupContextStorage.getStore();
            if (signupCtx) {
              signupCtx.inviteConsumed = true;
            }

            const existingAdmins = await dbInstance
              .select({ id: schema.user.id })
              .from(schema.user)
              .where(eq(schema.user.isAdmin, true))
              .limit(1);
            const isEmailAdmin = env.ADMIN_EMAILS.includes(createdUser.email.toLowerCase());
            if (signupCtx?.isBootstrapAdmin || isEmailAdmin || existingAdmins.length === 0) {
              await dbInstance
                .update(schema.user)
                .set({ isAdmin: true })
                .where(eq(schema.user.id, createdUser.id));
            }

            const existingMembership = await dbInstance
              .select({ id: schema.member.id })
              .from(schema.member)
              .where(eq(schema.member.userId, createdUser.id))
              .limit(1);

            if (existingMembership.length > 0) {
              return;
            }

            const now = new Date();
            const nowIso = now.toISOString();

            if (signupCtx?.grantOrgId) {
              const targetOrgRows = await dbInstance
                .select({ id: schema.organization.id })
                .from(schema.organization)
                .where(eq(schema.organization.id, signupCtx.grantOrgId))
                .limit(1);

              const targetOrg = targetOrgRows[0];
              if (targetOrg) {
                await dbInstance.insert(schema.member).values({
                  id: `mem_${nanoid(16)}`,
                  organizationId: targetOrg.id,
                  userId: createdUser.id,
                  role: signupCtx.grantRole,
                  createdAt: now,
                });

                await dbInstance.insert(schema.spaces).values({
                  id: `spc_${nanoid(16)}`,
                  orgId: targetOrg.id,
                  visibility: "private",
                  ownerUserId: createdUser.id,
                  slug: `personal-${nanoid(6).toLowerCase()}`,
                  name: "Personal",
                  icon: "folder",
                  description: "Default private project",
                  sortOrder: "i",
                  createdAt: nowIso,
                  updatedAt: nowIso,
                });

                await dbInstance
                  .update(schema.session)
                  .set({ activeOrganizationId: targetOrg.id })
                  .where(
                    and(
                      eq(schema.session.userId, createdUser.id),
                      isNull(schema.session.activeOrganizationId),
                    ),
                  );
                return;
              }
            }

            const orgId = `org_${nanoid(16)}`;
            const memberId = `mem_${nanoid(16)}`;
            const spaceId = `spc_${nanoid(16)}`;

            const displayName =
              createdUser.name?.trim() ||
              createdUser.email?.split("@")[0]?.trim() ||
              "Personal";
            const slug = `${slugifyBase(displayName)}-${nanoid(6).toLowerCase()}`;

            await dbInstance.insert(schema.organization).values({
              id: orgId,
              name: `${displayName}'s Workspace`,
              slug,
              logo: null,
              createdAt: now,
              metadata: JSON.stringify({ personal: true }),
            });

            await dbInstance.insert(schema.member).values({
              id: memberId,
              organizationId: orgId,
              userId: createdUser.id,
              role: "owner",
              createdAt: now,
            });

            await dbInstance.insert(schema.spaces).values({
              id: spaceId,
              orgId,
              visibility: "private",
              ownerUserId: createdUser.id,
              slug: "personal",
              name: "Personal",
              icon: "folder",
              description: "Default private project",
              sortOrder: "i",
              createdAt: nowIso,
              updatedAt: nowIso,
            });

            // Better Auth runs user.create.after post-transaction, after the initial sign-up
            // session was inserted, so backfill activeOrganizationId if still unset.
            await dbInstance
              .update(schema.session)
              .set({ activeOrganizationId: orgId })
              .where(
                and(
                  eq(schema.session.userId, createdUser.id),
                  isNull(schema.session.activeOrganizationId),
                ),
              );
          },
        },
      },
      session: {
        create: {
          before: async (sessionData) => {
            const current = sessionData as typeof sessionData & {
              activeOrganizationId?: string | null;
            };
            if (current.activeOrganizationId) {
              return { data: current };
            }

            const memberships = await dbInstance
              .select({ organizationId: schema.member.organizationId })
              .from(schema.member)
              .where(eq(schema.member.userId, sessionData.userId))
              .orderBy(asc(schema.member.createdAt))
              .limit(1);

            const firstOrgId = memberships[0]?.organizationId ?? null;
            if (!firstOrgId) {
              return { data: current };
            }

            return {
              data: {
                ...current,
                activeOrganizationId: firstOrgId,
              },
            };
          },
        },
      },
    },
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;

export const auth = createAuth(db);

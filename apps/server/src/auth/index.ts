import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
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

            const nowIso = new Date().toISOString();

            // Provision the user's default private project if they do not own any project yet.
            const existingOwned = await dbInstance
              .select({ id: schema.spaces.id })
              .from(schema.spaces)
              .where(eq(schema.spaces.ownerUserId, createdUser.id))
              .limit(1);

            if (existingOwned.length === 0) {
              const personalSpaceId = `spc_${nanoid(16)}`;
              await dbInstance.insert(schema.spaces).values({
                id: personalSpaceId,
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

              await dbInstance
                .insert(schema.spaceMembers)
                .values({
                  spaceId: personalSpaceId,
                  userId: createdUser.id,
                  role: "owner",
                  createdAt: nowIso,
                })
                .onConflictDoNothing();
            }

            // If signed up with a project-scoped invite code, grant project membership directly.
            if (signupCtx?.grantSpaceId) {
              const targetSpaces = await dbInstance
                .select({
                  id: schema.spaces.id,
                  visibility: schema.spaces.visibility,
                })
                .from(schema.spaces)
                .where(eq(schema.spaces.id, signupCtx.grantSpaceId))
                .limit(1);

              const targetSpace = targetSpaces[0];
              if (targetSpace) {
                await dbInstance
                  .insert(schema.spaceMembers)
                  .values({
                    spaceId: targetSpace.id,
                    userId: createdUser.id,
                    role: signupCtx.grantRole,
                    createdAt: nowIso,
                  })
                  .onConflictDoNothing();

                if (targetSpace.visibility !== "shared") {
                  await dbInstance
                    .update(schema.spaces)
                    .set({ visibility: "shared", updatedAt: nowIso })
                    .where(eq(schema.spaces.id, targetSpace.id));
                }
              }
            }
          },
        },
      },
    },
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;

export const auth = createAuth(db);

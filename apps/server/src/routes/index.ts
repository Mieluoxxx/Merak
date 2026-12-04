import type { NodeWebSocket } from "@hono/node-ws";
import { API_ROUTES } from "@merak/shared";
import type { Hono } from "hono";
import {
  auth as defaultAuth,
  type AuthInstance,
  type MerakDb,
} from "../auth/index.js";
import { createAuthMiddleware } from "../auth/middleware.js";
import {
  type SignupExecutionContext,
  signupContextStorage,
} from "../auth/signup-context.js";
import { db as defaultDb } from "../db/client.js";
import { resolveClientIp } from "../middleware/rate-limit.js";
import type { AppServices, ReservedInviteGrant } from "../services/types.js";
import { mountWsRoute, WsBroadcaster } from "../ws/index.js";
import { mountAdminRoutes } from "./admin.js";
import { mountMcpTokenRoutes } from "./mcp-tokens.js";
import { mountMediaRoutes } from "./media.js";
import { mountNodeRoutes } from "./nodes.js";
import { mountSearchRoutes } from "./search.js";
import { mountSpaceRoutes } from "./spaces.js";

export interface MountCoreRoutesOptions {
  auth?: AuthInstance;
  db?: MerakDb;
  broadcaster?: WsBroadcaster;
  enableWs?: boolean;
}

export interface MountedCoreRoutes {
  nodeWs?: NodeWebSocket;
}

async function extractInviteCodeFromRequest(
  rawReq: Request,
  headerValue: string | undefined,
): Promise<string | null> {
  const fromHeader = headerValue?.trim();
  if (fromHeader) return fromHeader;

  const contentType = rawReq.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) return null;

  try {
    const parsed = (await rawReq.clone().json()) as { inviteCode?: unknown } | null;
    if (parsed && typeof parsed.inviteCode === "string" && parsed.inviteCode.trim()) {
      return parsed.inviteCode.trim();
    }
  } catch {
    // Ignore malformed JSON here; Better Auth will handle body validation.
  }
  return null;
}

function withResolvedClientIp(rawReq: Request, clientIp: string): Request {
  const headers = new Headers(rawReq.headers);
  headers.delete("x-merak-client-ip");
  if (clientIp && clientIp !== "unknown") {
    headers.set("x-merak-client-ip", clientIp);
  }
  return new Request(rawReq, { headers });
}

export function mountCoreRoutes(
  app: Hono<any, any, any>,
  services: AppServices,
  options?: MountCoreRoutesOptions,
): MountedCoreRoutes {
  const authInstance = options?.auth ?? defaultAuth;
  const dbInstance = options?.db ?? defaultDb;

  // Enforce instance registration mode & invite codes before delegating sign-up to Better Auth.
  app.post(`${API_ROUTES.authBase}/sign-up/*`, async (c) => {
    const config = await services.admin.getPublicAuthConfig();
    const rawInviteCode = await extractInviteCodeFromRequest(
      c.req.raw,
      c.req.header("x-merak-invite-code"),
    );

    let reserved: ReservedInviteGrant | null = null;
    const isBootstrapAdmin = config.bootstrapRequired;

    if (!isBootstrapAdmin) {
      if (config.mode === "closed") {
        return c.json(
          {
            error: "Registration is currently closed by the administrator.",
            message: "Registration is currently closed by the administrator.",
            code: "REGISTRATION_CLOSED",
          },
          403,
        );
      }

      if (config.mode === "invite_only") {
        if (!rawInviteCode) {
          return c.json(
            {
              error: "An invite code is required to create an account.",
              message: "An invite code is required to create an account.",
              code: "INVITE_CODE_REQUIRED",
            },
            403,
          );
        }
        reserved = await services.admin.reserveInviteCode(rawInviteCode);
        if (!reserved) {
          return c.json(
            {
              error: "Invite code is invalid, expired, or has reached its usage limit.",
              message: "Invite code is invalid, expired, or has reached its usage limit.",
              code: "INVALID_INVITE_CODE",
            },
            403,
          );
        }
      } else if (rawInviteCode) {
        reserved = await services.admin.reserveInviteCode(rawInviteCode);
        if (!reserved) {
          return c.json(
            {
              error: "Invite code is invalid, expired, or has reached its usage limit.",
              message: "Invite code is invalid, expired, or has reached its usage limit.",
              code: "INVALID_INVITE_CODE",
            },
            403,
          );
        }
      }
    }

    const signupCtx: SignupExecutionContext = {
      isBootstrapAdmin,
      grantSpaceId: reserved?.grantSpaceId ?? null,
      grantRole: reserved?.grantRole ?? "editor",
      inviteCodeId: reserved?.inviteId ?? null,
      inviteConsumed: false,
    };

    try {
      const forwardedReq = withResolvedClientIp(c.req.raw, resolveClientIp(c));
      return await signupContextStorage.run(signupCtx, () =>
        authInstance.handler(forwardedReq),
      );
    } finally {
      if (signupCtx.inviteCodeId && !signupCtx.inviteConsumed) {
        await services.admin.releaseInviteCode(signupCtx.inviteCodeId);
      }
    }
  });

  // Better Auth handler (public auth endpoints)
  app.on(["POST", "GET"], `${API_ROUTES.authBase}/*`, (c) =>
    authInstance.handler(withResolvedClientIp(c.req.raw, resolveClientIp(c))),
  );

  // Dual session / MCP token auth middleware for protected API routes
  const authMiddleware = createAuthMiddleware({
    auth: authInstance,
    mcpTokens: services.mcpTokens,
    db: dbInstance,
  });

  const protectedPatterns = [
    API_ROUTES.me,
    API_ROUTES.wsTicket,
    API_ROUTES.invitesRedeem,
    API_ROUTES.usersSearch,
    API_ROUTES.adminSettings,
    API_ROUTES.adminInviteCodes,
    `${API_ROUTES.adminInviteCodes}/*`,
    API_ROUTES.adminBackups,
    `${API_ROUTES.adminBackups}/*`,
    API_ROUTES.spaces,
    `${API_ROUTES.spaces}/*`,
    API_ROUTES.nodes,
    `${API_ROUTES.nodes}/*`,
    API_ROUTES.media,
    `${API_ROUTES.media}/*`,
    API_ROUTES.search,
    API_ROUTES.mcpTokens,
    `${API_ROUTES.mcpTokens}/*`,
  ];

  for (const pattern of protectedPatterns) {
    app.use(pattern, authMiddleware);
  }

  mountAdminRoutes(app, services);
  mountSpaceRoutes(app, services);
  mountNodeRoutes(app, services);
  mountMediaRoutes(app, services);
  mountSearchRoutes(app, services);
  mountMcpTokenRoutes(app, services);

  const broadcaster =
    options?.broadcaster ??
    (services.realtime instanceof WsBroadcaster ? services.realtime : undefined);

  let nodeWs: NodeWebSocket | undefined;
  if (options?.enableWs !== false && broadcaster) {
    nodeWs = mountWsRoute(app, {
      auth: authInstance,
      mcpTokens: services.mcpTokens,
      db: dbInstance,
      broadcaster,
    });
  }

  return { nodeWs };
}

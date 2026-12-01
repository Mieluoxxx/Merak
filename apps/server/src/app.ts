import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { NodeWebSocket } from "@hono/node-ws";
import { API_ROUTES } from "@merak/shared";
import { MERAK_ARTIFACT_CSS, MERAK_ARTIFACT_JS, UI_SDK_MANIFEST } from "@merak/ui/artifact";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import type pg from "pg";
import { ZodError } from "zod";
import { auth, type AuthInstance, type MerakDb } from "./auth/index.js";
import {
  checkDatabaseHealth,
  db,
  dbDialect,
  pgPool,
  sqlite,
} from "./db/client.js";
import { env } from "./env.js";
import { mountMcpRoutes } from "./mcp/index.js";
import { createRateLimitMiddleware } from "./middleware/rate-limit.js";
import {
  mountCoreRoutes,
  type MountCoreRoutesOptions,
  type MountedCoreRoutes,
} from "./routes/index.js";
import { HttpError } from "./services/errors.js";
import { createServices, type CreatedAppServices } from "./services/index.js";

const require = createRequire(import.meta.url);
let cachedUiSdkWebCss: string | null = null;

function getUiSdkWebCss(): string {
  if (cachedUiSdkWebCss === null) {
    const cssPath = require.resolve("@ui-sdk/core/web.css");
    cachedUiSdkWebCss = fs.readFileSync(cssPath, "utf8");
  }
  return cachedUiSdkWebCss;
}

export interface CreateAppOptions {
  services?: CreatedAppServices;
  auth?: AuthInstance;
  db?: MerakDb;
  sqlite?: typeof sqlite;
  pgPool?: pg.Pool | null;
  enableWs?: boolean;
  serveStatic?: boolean;
}

export { mountCoreRoutes, type MountCoreRoutesOptions, type MountedCoreRoutes };

export function createServerApp(options?: CreateAppOptions): {
  app: Hono;
  nodeWs?: NodeWebSocket;
  services: CreatedAppServices;
} {
  const app = new Hono();
  const sqliteInstance = options?.sqlite !== undefined ? options.sqlite : sqlite;
  const pgPoolInstance = options?.pgPool !== undefined ? options.pgPool : pgPool;
  const dbInstance = options?.db ?? db;
  const authInstance = options?.auth ?? auth;
  const services: CreatedAppServices =
    options?.services ??
    createServices({
      db: dbInstance,
      sqlite: sqliteInstance,
      pgPool: pgPoolInstance,
      dialect: options?.pgPool ? "postgres" : options?.sqlite ? "sqlite" : dbDialect,
    });

  // Baseline security headers (media downloads and UI SDK set their own tailored headers).
  app.use("*", async (c, next) => {
    await next();
    const pending: Array<[string, string]> = [];
    if (!c.res.headers.has("X-Content-Type-Options")) {
      pending.push(["X-Content-Type-Options", "nosniff"]);
    }
    if (!c.res.headers.has("Referrer-Policy")) {
      pending.push(["Referrer-Policy", "strict-origin-when-cross-origin"]);
    }
    if (
      !c.req.path.startsWith("/ui-sdk/") &&
      !c.res.headers.has("X-Frame-Options")
    ) {
      pending.push(["X-Frame-Options", "SAMEORIGIN"]);
    }
    if (!c.res.headers.has("Permissions-Policy")) {
      pending.push(["Permissions-Policy", "camera=(), microphone=(), geolocation=()"]);
    }
    if (env.USE_SECURE_COOKIES && !c.res.headers.has("Strict-Transport-Security")) {
      pending.push([
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
      ]);
    }
    if (pending.length === 0) return;

    try {
      for (const [k, v] of pending) {
        c.res.headers.set(k, v);
      }
    } catch {
      const mutable = new Headers(c.res.headers);
      for (const [k, v] of pending) {
        mutable.set(k, v);
      }
      c.res = new Response(c.res.body, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers: mutable,
      });
    }
  });

  app.use(
    "/api/*",
    cors({
      origin: [...env.CORS_ORIGINS],
      allowHeaders: ["Content-Type", "Authorization", "X-Merak-Invite-Code"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      credentials: true,
    }),
  );

  app.use("/ui-sdk/*", cors({ origin: "*" }));

  // Rate limiting for public auth endpoints, upload tickets, MCP, and API routes.
  const authRateLimit = createRateLimitMiddleware({
    keyPrefix: "auth",
    windowMs: 5 * 60 * 1000,
    maxRequests: 30,
  });
  app.use(`${API_ROUTES.authBase}/sign-in/*`, authRateLimit);
  app.use(`${API_ROUTES.authBase}/sign-up/*`, authRateLimit);

  app.use(
    "/api/upload-tickets/*",
    createRateLimitMiddleware({
      keyPrefix: "upload-ticket",
      windowMs: 60 * 1000,
      maxRequests: 60,
    }),
  );

  app.use(
    API_ROUTES.mcp,
    createRateLimitMiddleware({
      keyPrefix: "mcp",
      windowMs: 60 * 1000,
      maxRequests: 240,
    }),
  );

  app.use(
    "/api/*",
    createRateLimitMiddleware({
      keyPrefix: "api",
      windowMs: 60 * 1000,
      maxRequests: 600,
    }),
  );

  const payloadTooLarge = (c: { json: (body: unknown, status: 413) => Response }) =>
    c.json(
      {
        error: "Request body exceeds the configured maximum size limit.",
        code: "PAYLOAD_TOO_LARGE",
      },
      413,
    );

  const mediaBodyLimit = bodyLimit({
    maxSize: env.MAX_MEDIA_BODY_BYTES,
    onError: payloadTooLarge,
  });
  const jsonBodyLimit = bodyLimit({
    maxSize: env.MAX_JSON_BODY_BYTES,
    onError: payloadTooLarge,
  });

  app.use(API_ROUTES.media, mediaBodyLimit);
  app.use("/api/upload-tickets/*", mediaBodyLimit);
  app.use("/api/*", async (c, next) => {
    if (
      c.req.path === API_ROUTES.media ||
      c.req.path.startsWith("/api/upload-tickets/")
    ) {
      await next();
      return;
    }
    return await jsonBodyLimit(c, next);
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        {
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
        err.status,
      );
    }
    if (err instanceof ZodError) {
      return c.json(
        {
          error: "Validation failed",
          code: "VALIDATION_ERROR",
          details: err.issues,
        },
        400,
      );
    }
    console.error("[merak:server] unhandled error:", err);
    return c.json({ error: err.message || "Internal Server Error" }, 500);
  });

  app.get(API_ROUTES.health, async (c) => {
    const status = await checkDatabaseHealth({
      sqlite: sqliteInstance,
      pgPool: pgPoolInstance,
    });
    return c.json(
      {
        ok: status.ok,
        db: status.db,
        storage: env.STORAGE_PROVIDER,
        timestamp: new Date().toISOString(),
      },
      status.ok ? 200 : 503,
    );
  });

  // Public read-only UI SDK assets shared by main app and sandboxed HTML Artifacts.
  app.get(API_ROUTES.uiSdkWebCss, (c) => {
    return c.text(getUiSdkWebCss(), 200, {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    });
  });

  app.get(API_ROUTES.uiSdkCss, (c) => {
    return c.text(MERAK_ARTIFACT_CSS, 200, {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    });
  });

  app.get(API_ROUTES.uiSdkJs, (c) => {
    return c.text(MERAK_ARTIFACT_JS, 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    });
  });

  app.get(API_ROUTES.uiSdkManifest, (c) => {
    return c.json(UI_SDK_MANIFEST);
  });

  const { nodeWs } = mountCoreRoutes(app, services, {
    auth: authInstance,
    db: dbInstance,
    broadcaster: services.broadcaster,
    enableWs: options?.enableWs,
  });

  mountMcpRoutes(app, services);

  // Serve built web bundle in production/single-host deployments.
  const shouldServeStatic =
    options?.serveStatic !== false &&
    env.SERVE_STATIC &&
    Boolean(env.STATIC_DIR) &&
    fs.existsSync(path.join(env.STATIC_DIR!, "index.html"));

  if (shouldServeStatic && env.STATIC_DIR) {
    const staticDir = env.STATIC_DIR;
    const indexHtml = fs.readFileSync(path.join(staticDir, "index.html"), "utf8");
    const staticMiddleware = serveStatic({
      root: staticDir,
    });

    app.use("*", async (c, next) => {
      if (
        c.req.path.startsWith("/api/") ||
        c.req.path === API_ROUTES.mcp ||
        c.req.path === API_ROUTES.ws ||
        c.req.path.startsWith("/ui-sdk/")
      ) {
        await next();
        return;
      }
      const res = await staticMiddleware(c, next);
      const targetRes = res instanceof Response ? res : c.res;
      if (targetRes && !targetRes.headers.has("Cache-Control")) {
        const cacheControl = c.req.path.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache";
        try {
          targetRes.headers.set("Cache-Control", cacheControl);
        } catch {
          // Ignore immutable headers.
        }
      }
      return res;
    });

    app.get("*", (c) => {
      if (
        c.req.path.startsWith("/api/") ||
        c.req.path === API_ROUTES.mcp ||
        c.req.path === API_ROUTES.ws ||
        c.req.path.startsWith("/ui-sdk/")
      ) {
        return c.json({ error: "Not Found" }, 404);
      }
      return c.html(indexHtml, 200, {
        "Cache-Control": "no-cache",
      });
    });
  }

  return { app, nodeWs, services };
}

export function createApp(options?: CreateAppOptions): Hono {
  return createServerApp(options).app;
}

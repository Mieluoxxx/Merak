import { createNodeWebSocket, type NodeWebSocket } from "@hono/node-ws";
import { API_ROUTES, COLLAB_BIN_MAGIC } from "@merak/shared";
import type { Hono } from "hono";
import {
  type AuthMiddlewareDeps,
  resolveAuthFromHeaders,
} from "../auth/middleware.js";
import { env } from "../env.js";
import type { AuthContext } from "../services/types.js";
import type { WsBroadcaster } from "./broadcaster.js";

export interface MountWsDeps extends AuthMiddlewareDeps {
  broadcaster: WsBroadcaster;
}

function isAllowedWsOrigin(originHeader: string, reqHeaders: Headers): boolean {
  const normalized = originHeader.trim().replace(/\/+$/, "");
  if (!normalized) return false;
  if (env.CORS_ORIGINS.includes(normalized)) {
    return true;
  }

  // Also allow exact same-origin upgrades matching the incoming Host header.
  const host = (reqHeaders.get("x-forwarded-host") ?? reqHeaders.get("host"))?.trim();
  if (!host) return false;
  try {
    const parsedOrigin = new URL(normalized);
    return parsedOrigin.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function mountWsRoute(
  app: Hono<any, any, any>,
  deps: MountWsDeps,
): NodeWebSocket {
  const nodeWs = createNodeWebSocket({ app });

  app.get(
    API_ROUTES.ws,
    async (c, next) => {
      const queryToken = c.req.query("token") ?? null;
      const wsTicket = c.req.query("ticket") ?? null;
      const originHeader = c.req.header("origin");
      const originAllowed = !originHeader || isAllowedWsOrigin(originHeader, c.req.raw.headers);

      // Only allow browser cookie authentication from trusted origins; untrusted origins require a verified independent credential.
      const ctx = await resolveAuthFromHeaders(c.req.raw.headers, deps, {
        queryToken,
        wsTicket,
        allowCookieSession: originAllowed,
      });
      if (!ctx) {
        if (!originAllowed) {
          return c.json({ error: "Forbidden origin" }, 403);
        }
        return c.json({ error: "Unauthorized" }, 401);
      }
      c.set("auth", ctx);
      await next();
    },
    nodeWs.upgradeWebSocket((c) => {
      const ctx = c.get("auth") as AuthContext;
      return {
        onOpen(_event, ws) {
          deps.broadcaster.addClient(ws, ctx);
        },
        async onMessage(event, ws) {
          try {
            if (typeof event.data === "string") {
              await deps.broadcaster.handleMessage(ws, event.data);
              return;
            }
            let bytes: Uint8Array | null = null;
            if (event.data instanceof ArrayBuffer) {
              bytes = new Uint8Array(event.data);
            } else if (ArrayBuffer.isView(event.data)) {
              bytes = new Uint8Array(
                event.data.buffer,
                event.data.byteOffset,
                event.data.byteLength,
              );
            }
            if (bytes && bytes.byteLength >= 4 && bytes[0] === COLLAB_BIN_MAGIC) {
              await deps.broadcaster.handleBinaryMessage(ws, bytes);
              return;
            }
            const text = bytes ? new TextDecoder().decode(bytes) : String(event.data);
            await deps.broadcaster.handleMessage(ws, text);
          } catch (err) {
            console.error("[merak:ws] unhandled message error:", err);
          }
        },
        onClose(_event, ws) {
          deps.broadcaster.removeClient(ws);
        },
        onError(_event, ws) {
          deps.broadcaster.removeClient(ws);
        },
      };
    }),
  );

  return nodeWs;
}

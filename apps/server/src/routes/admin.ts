import fs from "node:fs";
import { Readable } from "node:stream";
import {
  API_ROUTES,
  createInviteCodeInputSchema,
  type CurrentActorDto,
  redeemInviteCodeInputSchema,
  updateAdminSettingsInputSchema,
  type WsTicketResponseDto,
} from "@merak/shared";
import type { Hono } from "hono";
import { getAuthContext } from "../auth/middleware.js";
import { createWsTicket } from "../auth/ws-ticket.js";
import { env } from "../env.js";
import type { AppServices } from "../services/types.js";
import { parseJsonBody } from "./validation.js";

export function mountAdminRoutes(
  app: Hono<any, any, any>,
  services: AppServices,
): void {
  // Public registration policy endpoint consumed by AuthScreen before login.
  app.get(API_ROUTES.authConfig, async (c) => {
    const config = await services.admin.getPublicAuthConfig();
    return c.json(config, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.get(API_ROUTES.me, (c) => {
    const ctx = getAuthContext(c);
    const payload: CurrentActorDto = {
      userId: ctx.userId,
      email: ctx.userEmail ?? "",
      name: ctx.userName ?? "",
      isAdmin: ctx.isAdmin,
      wsUrl: env.PUBLIC_WS_URL ?? null,
    };
    return c.json(payload);
  });

  app.post(API_ROUTES.invitesRedeem, async (c) => {
    const ctx = getAuthContext(c);
    const input = await parseJsonBody(c, redeemInviteCodeInputSchema);
    const result = await services.admin.redeemInviteCode(ctx, input.code);
    return c.json(result);
  });

  // Short-lived stateless WebSocket ticket for cross-origin / Firebase Hosting deployments.
  app.post(API_ROUTES.wsTicket, (c) => {
    const ctx = getAuthContext(c);
    const issued = createWsTicket(ctx);
    const payload: WsTicketResponseDto = {
      ticket: issued.ticket,
      expiresAt: issued.expiresAt,
      wsUrl: env.PUBLIC_WS_URL ?? null,
    };
    return c.json(payload, 200, {
      "Cache-Control": "no-store",
    });
  });

  app.get(API_ROUTES.adminSettings, async (c) => {
    const ctx = getAuthContext(c);
    const settings = await services.admin.getAdminSettings(ctx);
    return c.json(settings);
  });

  app.patch(API_ROUTES.adminSettings, async (c) => {
    const ctx = getAuthContext(c);
    const input = await parseJsonBody(c, updateAdminSettingsInputSchema);
    const updated = await services.admin.updateRegistrationMode(
      ctx,
      input.registrationMode,
    );
    return c.json(updated);
  });

  app.get(API_ROUTES.adminInviteCodes, async (c) => {
    const ctx = getAuthContext(c);
    const codes = await services.admin.listInviteCodes(ctx);
    return c.json(codes);
  });

  app.post(API_ROUTES.adminInviteCodes, async (c) => {
    const ctx = getAuthContext(c);
    const input = await parseJsonBody(c, createInviteCodeInputSchema);
    const created = await services.admin.createInviteCode(ctx, input);
    return c.json(created, 201);
  });

  app.delete(`${API_ROUTES.adminInviteCodes}/:inviteId`, async (c) => {
    const ctx = getAuthContext(c);
    const inviteId = c.req.param("inviteId");
    await services.admin.deleteInviteCode(ctx, inviteId);
    return c.body(null, 204);
  });

  app.get(API_ROUTES.adminBackups, async (c) => {
    const ctx = getAuthContext(c);
    const overview = await services.backups.getOverview(ctx);
    return c.json(overview);
  });

  app.post(API_ROUTES.adminBackups, async (c) => {
    const ctx = getAuthContext(c);
    const created = await services.backups.createBackupNow(ctx, "manual");
    return c.json(created, 201);
  });

  app.get(`${API_ROUTES.adminBackups}/:snapshotId/download`, async (c) => {
    const ctx = getAuthContext(c);
    const snapshotId = c.req.param("snapshotId");
    const file = await services.backups.getSnapshotDbFile(ctx, snapshotId);
    const stream = Readable.toWeb(fs.createReadStream(file.filePath)) as ReadableStream;
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.sqlite3",
        "Content-Length": String(file.sizeBytes),
        "Content-Disposition": `attachment; filename="${file.filename.replace(/[^\x20-\x7e]/g, "_").replace(/[\r\n"\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ETag: `"${file.sha256}"`,
      },
    });
  });

  app.delete(`${API_ROUTES.adminBackups}/:snapshotId`, async (c) => {
    const ctx = getAuthContext(c);
    const snapshotId = c.req.param("snapshotId");
    await services.backups.deleteSnapshot(ctx, snapshotId);
    return c.body(null, 204);
  });
}

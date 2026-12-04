import {
  addSpaceMemberInputSchema,
  API_ROUTES,
  createSpaceInputSchema,
  createSpaceInviteCodeInputSchema,
  spaceVisibilitySchema,
  updateSpaceInputSchema,
  updateSpaceMemberInputSchema,
} from "@merak/shared";
import type { Hono } from "hono";
import { getAuthContext } from "../auth/middleware.js";
import { BadRequestError, NotFoundError } from "../services/errors.js";
import type { AppServices } from "../services/types.js";
import { parseJsonBody } from "./validation.js";

export function mountSpaceRoutes(
  app: Hono<any, any, any>,
  services: AppServices,
): void {
  app.get(API_ROUTES.usersSearch, async (c) => {
    const ctx = getAuthContext(c);
    const q = c.req.query("q") ?? "";
    const users = await services.spaces.searchUsers(ctx, q);
    return c.json(users);
  });

  app.get(API_ROUTES.spaces, async (c) => {
    const ctx = getAuthContext(c);
    const rawVisibility = c.req.query("visibility");
    let visibility: "shared" | "private" | undefined;
    if (rawVisibility !== undefined && rawVisibility !== "") {
      const parsed = spaceVisibilitySchema.safeParse(rawVisibility);
      if (!parsed.success) {
        throw new BadRequestError("Invalid project visibility", parsed.error.issues);
      }
      visibility = parsed.data;
    }

    const spaces = await services.spaces.listSpaces(ctx, visibility);
    return c.json(spaces);
  });

  app.post(API_ROUTES.spaces, async (c) => {
    const ctx = getAuthContext(c);
    const input = await parseJsonBody(c, createSpaceInputSchema);
    const created = await services.spaces.createSpace(ctx, input);
    return c.json(created, 201);
  });

  app.get(`${API_ROUTES.spaces}/:spaceId/tree`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const tree = await services.nodes.getTree(ctx, spaceId);
    return c.json(tree);
  });

  app.get(`${API_ROUTES.spaces}/:spaceId/members`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const members = await services.spaces.listMembers(ctx, spaceId);
    return c.json(members);
  });

  app.post(`${API_ROUTES.spaces}/:spaceId/members`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const input = await parseJsonBody(c, addSpaceMemberInputSchema);
    const added = await services.spaces.addMember(ctx, spaceId, input);
    return c.json(added, 201);
  });

  app.patch(`${API_ROUTES.spaces}/:spaceId/members/:userId`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const userId = c.req.param("userId");
    const input = await parseJsonBody(c, updateSpaceMemberInputSchema);
    const updated = await services.spaces.updateMemberRole(ctx, spaceId, userId, input);
    return c.json(updated);
  });

  app.delete(`${API_ROUTES.spaces}/:spaceId/members/:userId`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const userId = c.req.param("userId");
    await services.spaces.removeMember(ctx, spaceId, userId);
    return c.body(null, 204);
  });

  app.get(`${API_ROUTES.spaces}/:spaceId/invites`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const invites = await services.admin.listSpaceInviteCodes(ctx, spaceId);
    return c.json(invites);
  });

  app.post(`${API_ROUTES.spaces}/:spaceId/invites`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const input = await parseJsonBody(c, createSpaceInviteCodeInputSchema);
    const created = await services.admin.createSpaceInviteCode(ctx, spaceId, input);
    return c.json(created, 201);
  });

  app.delete(`${API_ROUTES.spaces}/:spaceId/invites/:inviteId`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const inviteId = c.req.param("inviteId");
    await services.admin.deleteSpaceInviteCode(ctx, spaceId, inviteId);
    return c.body(null, 204);
  });

  app.get(`${API_ROUTES.spaces}/:spaceId`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const space = await services.spaces.getSpace(ctx, spaceId);
    if (!space) {
      throw new NotFoundError("Space not found");
    }
    return c.json(space);
  });

  app.patch(`${API_ROUTES.spaces}/:spaceId`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    const input = await parseJsonBody(c, updateSpaceInputSchema);
    const updated = await services.spaces.updateSpace(ctx, spaceId, input);
    return c.json(updated);
  });

  app.delete(`${API_ROUTES.spaces}/:spaceId`, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.param("spaceId");
    await services.spaces.deleteSpace(ctx, spaceId);
    return c.body(null, 204);
  });
}

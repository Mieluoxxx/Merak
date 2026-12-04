import { wsClientMessageSchema, type WsServerEvent } from "@merak/shared";
import { and, eq } from "drizzle-orm";
import type { MerakDb } from "../auth/index.js";
import { canAccessSpace } from "../auth/middleware.js";
import * as schema from "../db/schema.js";
import type { AuthContext, RealtimeBroadcaster } from "../services/types.js";

export interface WsClientSocket {
  send(data: string): void;
  close?(code?: number, reason?: string): void;
}

interface ClientSession {
  ctx: AuthContext;
  subscribedSpaces: Set<string>;
}

export class WsBroadcaster implements RealtimeBroadcaster {
  private readonly db: MerakDb;
  private readonly clients = new Map<WsClientSocket, ClientSession>();
  private readonly spaceSubscribers = new Map<string, Set<WsClientSocket>>();
  private readonly userClients = new Map<string, Set<WsClientSocket>>();

  constructor(db: MerakDb) {
    this.db = db;
  }

  addClient(ws: WsClientSocket, ctx: AuthContext): void {
    this.clients.set(ws, {
      ctx,
      subscribedSpaces: new Set(),
    });
    let userSet = this.userClients.get(ctx.userId);
    if (!userSet) {
      userSet = new Set();
      this.userClients.set(ctx.userId, userSet);
    }
    userSet.add(ws);
  }

  removeClient(ws: WsClientSocket): void {
    const session = this.clients.get(ws);
    if (!session) return;

    for (const spaceId of session.subscribedSpaces) {
      const subSet = this.spaceSubscribers.get(spaceId);
      if (subSet) {
        subSet.delete(ws);
        if (subSet.size === 0) {
          this.spaceSubscribers.delete(spaceId);
        }
      }
    }

    const userSet = this.userClients.get(session.ctx.userId);
    if (userSet) {
      userSet.delete(ws);
      if (userSet.size === 0) {
        this.userClients.delete(session.ctx.userId);
      }
    }

    this.clients.delete(ws);
  }

  revokeSpaceSubscription(userId: string, spaceId: string): void {
    const userSet = this.userClients.get(userId);
    if (!userSet) return;
    for (const ws of [...userSet]) {
      this.unsubscribe(ws, spaceId);
    }
  }

  async subscribe(ws: WsClientSocket, spaceId: string): Promise<boolean> {
    const session = this.clients.get(ws);
    if (!session) return false;

    if (!canAccessSpace(session.ctx, spaceId)) {
      this.safeSend(ws, JSON.stringify({ type: "error", message: "Forbidden space" }));
      return false;
    }

    const membership = await this.db
      .select({ spaceId: schema.spaceMembers.spaceId })
      .from(schema.spaceMembers)
      .where(
        and(
          eq(schema.spaceMembers.spaceId, spaceId),
          eq(schema.spaceMembers.userId, session.ctx.userId),
        ),
      )
      .limit(1);

    if (membership.length === 0) {
      this.safeSend(ws, JSON.stringify({ type: "error", message: "Space not found" }));
      return false;
    }

    session.subscribedSpaces.add(spaceId);
    let subSet = this.spaceSubscribers.get(spaceId);
    if (!subSet) {
      subSet = new Set();
      this.spaceSubscribers.set(spaceId, subSet);
    }
    subSet.add(ws);
    return true;
  }

  unsubscribe(ws: WsClientSocket, spaceId: string): void {
    const session = this.clients.get(ws);
    if (!session) return;

    session.subscribedSpaces.delete(spaceId);
    const subSet = this.spaceSubscribers.get(spaceId);
    if (subSet) {
      subSet.delete(ws);
      if (subSet.size === 0) {
        this.spaceSubscribers.delete(spaceId);
      }
    }
  }

  async handleMessage(ws: WsClientSocket, rawMessage: string): Promise<void> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMessage);
    } catch {
      this.safeSend(ws, JSON.stringify({ type: "error", message: "Invalid JSON" }));
      return;
    }

    const parsed = wsClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.safeSend(ws, JSON.stringify({ type: "error", message: "Invalid message" }));
      return;
    }

    const message = parsed.data;
    switch (message.type) {
      case "ping":
        this.safeSend(ws, JSON.stringify({ type: "pong" }));
        return;
      case "subscribe":
        await this.subscribe(ws, message.spaceId);
        return;
      case "unsubscribe":
        this.unsubscribe(ws, message.spaceId);
        return;
    }
  }

  publish(event: WsServerEvent, opts?: { targetUserIds?: string[] }): void {
    const payload = JSON.stringify(event);

    if (opts?.targetUserIds && opts.targetUserIds.length > 0) {
      const sent = new Set<WsClientSocket>();
      for (const userId of new Set(opts.targetUserIds)) {
        const userSet = this.userClients.get(userId);
        if (!userSet) continue;
        for (const ws of [...userSet]) {
          if (sent.has(ws)) continue;
          const session = this.clients.get(ws);
          if (!session) continue;
          if (event.spaceId && !canAccessSpace(session.ctx, event.spaceId)) {
            continue;
          }
          sent.add(ws);
          this.safeSend(ws, payload);
        }
      }
      return;
    }

    if (
      (event.type === "media.created" || event.type === "media.deleted") &&
      event.spaceId === null
    ) {
      const userSet = this.userClients.get(event.actorId);
      if (!userSet) return;
      for (const ws of [...userSet]) {
        this.safeSend(ws, payload);
      }
      return;
    }

    if (!event.spaceId) return;

    const subSet = this.spaceSubscribers.get(event.spaceId);
    if (!subSet) return;

    for (const ws of [...subSet]) {
      const session = this.clients.get(ws);
      if (!session) continue;
      if (!canAccessSpace(session.ctx, event.spaceId)) {
        continue;
      }
      this.safeSend(ws, payload);
    }
  }

  getClientCount(): number {
    return this.clients.size;
  }

  getSpaceSubscriberCount(spaceId: string): number {
    return this.spaceSubscribers.get(spaceId)?.size ?? 0;
  }

  private safeSend(ws: WsClientSocket, payload: string): void {
    try {
      ws.send(payload);
    } catch {
      this.removeClient(ws);
    }
  }
}

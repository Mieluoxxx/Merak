import {
  type CollabPeerPresence,
  type CollabPresenceActivity,
  type SpaceMemberRole,
  wsClientMessageSchema,
  type WsServerEvent,
} from "@merak/shared";
import { and, eq } from "drizzle-orm";
import type { MerakDb } from "../auth/index.js";
import { canAccessSpace, getSpaceMembership, isMcpTokenActive } from "../auth/middleware.js";
import {
  type CollabService,
  decodeBase64Bytes,
  encodeBytesBase64,
  MAX_YJS_STATE_VECTOR_BYTES,
  MAX_YJS_UPDATE_BYTES,
} from "../collab/index.js";
import * as schema from "../db/schema.js";
import type { AuthContext, RealtimeBroadcaster } from "../services/types.js";

export interface WsClientSocket {
  send(data: string): void;
  close?(code?: number, reason?: string): void;
}

interface NodeRoomMember {
  nodeId: string;
  spaceId: string;
  role: SpaceMemberRole;
  color: string;
  state: CollabPresenceActivity;
  lastActiveAt: number;
  clientId?: number;
  lastAwarenessUpdate?: string;
  editingTimer?: ReturnType<typeof setTimeout>;
}

type BufferedJoinEvent =
  | {
      kind: "update";
      collabGeneration: number;
      seq: number;
      event: Extract<WsServerEvent, { type: "collab.sync.update" }>;
    }
  | {
      kind: "reset";
      collabGeneration: number;
      event: Extract<WsServerEvent, { type: "collab.sync.reset" }>;
    };

interface ClientSession {
  clientKey: string;
  ctx: AuthContext;
  subscribedSpaces: Set<string>;
  joinedNodes: Map<string, NodeRoomMember>;
  joiningBuffers: Map<string, BufferedJoinEvent[]>;
  expiryTimer?: ReturnType<typeof setTimeout>;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

function isTokenExpiredLocally(ctx: AuthContext): boolean {
  if (ctx.authType !== "mcp-token" || !ctx.tokenExpiresAt) return false;
  const expMs = Date.parse(ctx.tokenExpiresAt);
  return Number.isNaN(expMs) || expMs <= Date.now();
}

interface AgentPresenceEntry {
  peer: CollabPeerPresence;
  spaceId: string;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_COLLAB_COLORS = [
  "#2563eb",
  "#9333ea",
  "#db2777",
  "#ea580c",
  "#16a34a",
  "#0891b2",
  "#ca8a04",
  "#dc2626",
] as const;

const EDITING_IDLE_TIMEOUT_MS = 3_500;
const AGENT_PRESENCE_TTL_MS = 4_000;
const MAX_AWARENESS_BASE64_LENGTH = 64 * 1024;

function pickStableColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return DEFAULT_COLLAB_COLORS[Math.abs(hash) % DEFAULT_COLLAB_COLORS.length]!;
}

function resolveDisplayName(ctx: AuthContext): string {
  if (ctx.actorType === "agent") {
    return ctx.tokenName?.trim() || "AI Agent";
  }
  return ctx.userName?.trim() || ctx.userEmail?.split("@")[0] || "Collaborator";
}

export class WsBroadcaster implements RealtimeBroadcaster {
  private readonly db: MerakDb;
  private readonly collab?: CollabService;
  private readonly clients = new Map<WsClientSocket, ClientSession>();
  private readonly spaceSubscribers = new Map<string, Set<WsClientSocket>>();
  private readonly userClients = new Map<string, Set<WsClientSocket>>();
  private readonly tokenClients = new Map<string, Set<WsClientSocket>>();
  private readonly nodeRooms = new Map<string, Set<WsClientSocket>>();
  private readonly joiningRooms = new Map<string, Set<WsClientSocket>>();
  private readonly agentPresences = new Map<string, Map<string, AgentPresenceEntry>>();
  private clientSeq = 0;
  private membershipChangeSeq = 0;

  constructor(db: MerakDb, collab?: CollabService) {
    this.db = db;
    this.collab = collab;
  }

  addClient(ws: WsClientSocket, ctx: AuthContext): void {
    this.clientSeq += 1;
    const session: ClientSession = {
      clientKey: `ws-${this.clientSeq}`,
      ctx,
      subscribedSpaces: new Set(),
      joinedNodes: new Map(),
      joiningBuffers: new Map(),
    };
    this.clients.set(ws, session);
    let userSet = this.userClients.get(ctx.userId);
    if (!userSet) {
      userSet = new Set();
      this.userClients.set(ctx.userId, userSet);
    }
    userSet.add(ws);

    if (ctx.authType === "mcp-token" && ctx.tokenId) {
      let tokenSet = this.tokenClients.get(ctx.tokenId);
      if (!tokenSet) {
        tokenSet = new Set();
        this.tokenClients.set(ctx.tokenId, tokenSet);
      }
      tokenSet.add(ws);
      this.scheduleTokenExpiry(ws, session);
    }
  }

  private scheduleTokenExpiry(ws: WsClientSocket, session: ClientSession): void {
    if (session.expiryTimer) {
      clearTimeout(session.expiryTimer);
      session.expiryTimer = undefined;
    }
    if (session.ctx.authType !== "mcp-token" || !session.ctx.tokenExpiresAt) {
      return;
    }
    const expMs = Date.parse(session.ctx.tokenExpiresAt);
    if (Number.isNaN(expMs)) {
      this.disconnectRevokedTokenSocket(ws, "MCP token expired");
      return;
    }
    const remaining = expMs - Date.now();
    if (remaining <= 0) {
      this.disconnectRevokedTokenSocket(ws, "MCP token expired");
      return;
    }
    const delay = Math.min(remaining, MAX_TIMEOUT_MS);
    session.expiryTimer = setTimeout(() => {
      session.expiryTimer = undefined;
      if (!this.clients.has(ws)) return;
      if (isTokenExpiredLocally(session.ctx)) {
        this.disconnectRevokedTokenSocket(ws, "MCP token expired");
      } else {
        this.scheduleTokenExpiry(ws, session);
      }
    }, delay);
    session.expiryTimer.unref();
  }

  removeClient(ws: WsClientSocket): void {
    const session = this.clients.get(ws);
    if (!session) return;

    if (session.expiryTimer) {
      clearTimeout(session.expiryTimer);
      session.expiryTimer = undefined;
    }

    // Clean up any in-flight join buffers for this socket.
    for (const nodeId of [...session.joiningBuffers.keys()]) {
      this.removeJoiningBuffer(ws, session, nodeId);
    }

    // Leave all joined document collab rooms and immediately clear remote cursors + presence.
    for (const nodeId of [...session.joinedNodes.keys()]) {
      this.leaveNodeInternal(ws, session, nodeId);
    }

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

    if (session.ctx.authType === "mcp-token" && session.ctx.tokenId) {
      const tokenSet = this.tokenClients.get(session.ctx.tokenId);
      if (tokenSet) {
        tokenSet.delete(ws);
        if (tokenSet.size === 0) {
          this.tokenClients.delete(session.ctx.tokenId);
        }
      }
    }

    this.clients.delete(ws);
  }

  revokeMcpToken(tokenId: string): void {
    const tokenSet = this.tokenClients.get(tokenId);
    if (!tokenSet) return;
    for (const ws of [...tokenSet]) {
      this.disconnectRevokedTokenSocket(ws, "MCP token revoked");
    }
  }

  private disconnectRevokedTokenSocket(ws: WsClientSocket, reason: string): void {
    const session = this.clients.get(ws);
    if (!session) return;
    for (const nodeId of [...session.joinedNodes.keys()]) {
      this.safeSend(
        ws,
        JSON.stringify({
          type: "collab.error",
          nodeId,
          code: "FORBIDDEN",
          message: reason,
        } satisfies WsServerEvent),
      );
    }
    this.removeClient(ws);
    try {
      ws.close?.(4001, reason);
    } catch {
      // Ignore close errors on already-closing sockets
    }
  }

  private removeJoiningBuffer(
    ws: WsClientSocket,
    session: ClientSession,
    nodeId: string,
    expectedBuffer?: BufferedJoinEvent[],
  ): void {
    if (expectedBuffer && session.joiningBuffers.get(nodeId) !== expectedBuffer) {
      return;
    }
    session.joiningBuffers.delete(nodeId);
    const joiningSet = this.joiningRooms.get(nodeId);
    if (joiningSet) {
      joiningSet.delete(ws);
      if (joiningSet.size === 0) {
        this.joiningRooms.delete(nodeId);
      }
    }
  }

  private bufferForJoiningRoom(
    nodeId: string,
    entry: BufferedJoinEvent,
    exclude?: WsClientSocket,
  ): void {
    const joiningSet = this.joiningRooms.get(nodeId);
    if (!joiningSet || joiningSet.size === 0) return;
    for (const peerWs of joiningSet) {
      if (peerWs === exclude) continue;
      const peerSession = this.clients.get(peerWs);
      const buffer = peerSession?.joiningBuffers.get(nodeId);
      if (buffer) {
        buffer.push(entry);
      }
    }
  }

  revokeSpaceSubscription(userId: string, spaceId: string): void {
    this.membershipChangeSeq += 1;
    const userSet = this.userClients.get(userId);
    if (!userSet) return;
    for (const ws of [...userSet]) {
      this.unsubscribe(ws, spaceId);
      const session = this.clients.get(ws);
      if (!session) continue;
      for (const [nodeId, member] of [...session.joinedNodes.entries()]) {
        if (member.spaceId === spaceId) {
          this.leaveNodeInternal(ws, session, nodeId);
          this.safeSend(
            ws,
            JSON.stringify({
              type: "collab.error",
              nodeId,
              code: "FORBIDDEN",
              message: "Project access revoked",
            } satisfies WsServerEvent),
          );
        }
      }
    }
  }

  updateUserSpaceRole(userId: string, spaceId: string, role: SpaceMemberRole): void {
    this.membershipChangeSeq += 1;
    const userSet = this.userClients.get(userId);
    if (!userSet) return;
    for (const ws of [...userSet]) {
      const session = this.clients.get(ws);
      if (!session) continue;
      for (const [nodeId, member] of session.joinedNodes.entries()) {
        if (member.spaceId !== spaceId) continue;
        member.role = role;
        if (role === "viewer" && member.state === "editing") {
          this.clearEditingTimer(member);
          member.state = "viewing";
          this.broadcastPresenceState(nodeId, spaceId);
        }
      }
    }
  }

  pulseAgentPresence(nodeId: string, spaceId: string, ctx: AuthContext): void {
    if (ctx.actorType !== "agent") return;
    const room = this.nodeRooms.get(nodeId);
    if (!room || room.size === 0) return;

    let nodeAgents = this.agentPresences.get(nodeId);
    if (!nodeAgents) {
      nodeAgents = new Map();
      this.agentPresences.set(nodeId, nodeAgents);
    }

    const agentKey = `agent:${ctx.tokenId ?? ctx.userId}`;
    const existing = nodeAgents.get(agentKey);
    if (existing) {
      clearTimeout(existing.timer);
    }

    const label = ctx.tokenName?.trim() || "AI Agent";
    const peer: CollabPeerPresence = {
      clientKey: agentKey,
      userId: ctx.userId,
      name: label,
      color: "#7c3aed",
      actorType: "agent",
      actorLabel: label,
      state: "editing",
      lastActiveAt: Date.now(),
    };

    const timer = setTimeout(() => {
      const currentMap = this.agentPresences.get(nodeId);
      if (!currentMap) return;
      currentMap.delete(agentKey);
      if (currentMap.size === 0) {
        this.agentPresences.delete(nodeId);
      }
      this.broadcastPresenceState(nodeId, spaceId);
    }, AGENT_PRESENCE_TTL_MS);
    timer.unref();

    nodeAgents.set(agentKey, { peer, spaceId, timer });
    this.broadcastPresenceState(nodeId, spaceId);
  }

  async subscribe(ws: WsClientSocket, spaceId: string): Promise<boolean> {
    const session = this.clients.get(ws);
    if (!session) return false;

    if (isTokenExpiredLocally(session.ctx) || !(await isMcpTokenActive(this.db, session.ctx))) {
      this.disconnectRevokedTokenSocket(ws, "MCP token revoked or expired");
      return false;
    }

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
    const session = this.clients.get(ws);
    if (session && isTokenExpiredLocally(session.ctx)) {
      this.disconnectRevokedTokenSocket(ws, "MCP token expired");
      return;
    }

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
      case "collab.join":
        await this.handleCollabJoin(ws, message);
        return;
      case "collab.leave":
        this.handleCollabLeave(ws, message.nodeId);
        return;
      case "collab.sync.update":
        await this.handleCollabSyncUpdate(ws, message);
        return;
      case "collab.awareness.update":
        this.handleCollabAwarenessUpdate(ws, message);
        return;
      case "collab.presence":
        this.handleCollabPresence(ws, message);
        return;
    }
  }

  private async handleCollabJoin(
    ws: WsClientSocket,
    message: {
      nodeId: string;
      stateVector?: string;
      collabGeneration?: number;
      color?: string;
      clientId?: number;
    },
  ): Promise<void> {
    const session = this.clients.get(ws);
    if (!session || !this.collab) return;

    const seqBeforeJoin = this.membershipChangeSeq;
    const clientStateVector = message.stateVector
      ? decodeBase64Bytes(message.stateVector, MAX_YJS_STATE_VECTOR_BYTES) ?? undefined
      : undefined;

    // Buffer live updates/resets during the async state load so no committed update is missed before room registration.
    const joinBuffer: BufferedJoinEvent[] = [];
    session.joiningBuffers.set(message.nodeId, joinBuffer);
    let joiningSet = this.joiningRooms.get(message.nodeId);
    if (!joiningSet) {
      joiningSet = new Set();
      this.joiningRooms.set(message.nodeId, joiningSet);
    }
    joiningSet.add(ws);

    try {
      let loaded = await this.collab.loadDocState(session.ctx, message.nodeId, {
        clientStateVector,
        clientGeneration: message.collabGeneration,
      });

      // If another client seeded the document while our initial empty read was in flight, reload once cleanly.
      if (loaded.ok && loaded.needsSeed) {
        const loadedGen = loaded.collabGeneration;
        if (
          joinBuffer.some(
            (entry) => entry.kind === "update" && entry.collabGeneration === loadedGen,
          )
        ) {
          loaded = await this.collab.loadDocState(session.ctx, message.nodeId, {
            clientStateVector,
            clientGeneration: message.collabGeneration,
          });
        }
      }

      if (!loaded.ok) {
        this.removeJoiningBuffer(ws, session, message.nodeId, joinBuffer);
        if (
          loaded.code === "FORBIDDEN" &&
          session.ctx.authType === "mcp-token" &&
          !(await isMcpTokenActive(this.db, session.ctx))
        ) {
          this.disconnectRevokedTokenSocket(ws, loaded.message);
          return;
        }
        this.safeSend(
          ws,
          JSON.stringify({
            type: "collab.error",
            nodeId: message.nodeId,
            code: loaded.code,
            message: loaded.message,
          } satisfies WsServerEvent),
        );
        return;
      }

      // Re-check socket is still connected and membership was not revoked/downgraded during the async DB read.
      if (!this.clients.has(ws)) return;
      let effectiveRole = loaded.role;
      if (this.membershipChangeSeq !== seqBeforeJoin) {
        const freshRole = await getSpaceMembership(this.db, session.ctx.userId, loaded.spaceId);
        if (!freshRole || !this.clients.has(ws)) {
          this.removeJoiningBuffer(ws, session, message.nodeId, joinBuffer);
          this.safeSend(
            ws,
            JSON.stringify({
              type: "collab.error",
              nodeId: message.nodeId,
              code: "FORBIDDEN",
              message: "Project access revoked",
            } satisfies WsServerEvent),
          );
          return;
        }
        effectiveRole = freshRole;
      }

      // Atomically swap from joining buffer into the live room before sending initial state + buffered delta.
      this.removeJoiningBuffer(ws, session, message.nodeId, joinBuffer);

      let room = this.nodeRooms.get(message.nodeId);
      if (!room) {
        room = new Set();
        this.nodeRooms.set(message.nodeId, room);
      }
      room.add(ws);

      const existingMember = session.joinedNodes.get(message.nodeId);
      const member: NodeRoomMember = existingMember ?? {
        nodeId: message.nodeId,
        spaceId: loaded.spaceId,
        role: effectiveRole,
        color: message.color || pickStableColor(session.ctx.userId),
        state: "viewing",
        lastActiveAt: Date.now(),
        clientId: message.clientId,
      };
      member.spaceId = loaded.spaceId;
      member.role = effectiveRole;
      member.lastActiveAt = Date.now();
      if (message.color) member.color = message.color;
      if (message.clientId !== undefined) member.clientId = message.clientId;
      session.joinedNodes.set(message.nodeId, member);

      this.safeSend(
        ws,
        JSON.stringify({
          type: "collab.sync.state",
          nodeId: loaded.nodeId,
          spaceId: loaded.spaceId,
          role: effectiveRole,
          isLocked: loaded.isLocked,
          collabGeneration: loaded.collabGeneration,
          latestSeq: loaded.latestSeq,
          projectedSeq: loaded.projectedSeq,
          update: loaded.update ? encodeBytesBase64(loaded.update) : null,
          stateVector: loaded.stateVector ? encodeBytesBase64(loaded.stateVector) : null,
          contentVersion: loaded.contentVersion,
          needsSeed: loaded.needsSeed,
          ...(loaded.needsSeed && loaded.seedContent !== undefined
            ? { seedContent: loaded.seedContent }
            : {}),
          ...(loaded.resetRequired ? { resetRequired: true } : {}),
        } satisfies WsServerEvent),
      );

      // Replay all buffered updates from this generation (Postgres IDs can commit out-of-order; Yjs is idempotent).
      const bufferedUpdates = joinBuffer
        .filter(
          (entry): entry is Extract<BufferedJoinEvent, { kind: "update" }> =>
            entry.kind === "update" && entry.collabGeneration === loaded.collabGeneration,
        )
        .sort((a, b) => a.seq - b.seq);
      for (const item of bufferedUpdates) {
        this.safeSend(ws, JSON.stringify(item.event));
      }

      const bufferedReset = joinBuffer.find(
        (entry): entry is Extract<BufferedJoinEvent, { kind: "reset" }> =>
          entry.kind === "reset" && entry.collabGeneration > loaded.collabGeneration,
      );
      if (bufferedReset) {
        this.safeSend(ws, JSON.stringify(bufferedReset.event));
      }

      // Hydrate existing peers' latest awareness states immediately on join (0 extra RTT).
      for (const peerWs of [...room]) {
        if (peerWs === ws) continue;
        const peerSession = this.clients.get(peerWs);
        const peerMember = peerSession?.joinedNodes.get(message.nodeId);
        if (peerMember?.lastAwarenessUpdate) {
          this.safeSend(
            ws,
            JSON.stringify({
              type: "collab.awareness.update",
              nodeId: message.nodeId,
              spaceId: loaded.spaceId,
              update: peerMember.lastAwarenessUpdate,
            } satisfies WsServerEvent),
          );
        }
      }

      this.broadcastPresenceState(message.nodeId, loaded.spaceId);
    } finally {
      if (this.clients.has(ws)) {
        this.removeJoiningBuffer(ws, session, message.nodeId, joinBuffer);
      }
    }
  }

  private handleCollabLeave(ws: WsClientSocket, nodeId: string): void {
    const session = this.clients.get(ws);
    if (!session) return;
    this.leaveNodeInternal(ws, session, nodeId);
  }

  private leaveNodeInternal(ws: WsClientSocket, session: ClientSession, nodeId: string): void {
    const member = session.joinedNodes.get(nodeId);
    if (!member) return;

    this.clearEditingTimer(member);
    session.joinedNodes.delete(nodeId);

    const room = this.nodeRooms.get(nodeId);
    if (room) {
      room.delete(ws);
      if (room.size === 0) {
        this.nodeRooms.delete(nodeId);
      } else {
        if (member.clientId !== undefined) {
          this.broadcastToNodeRoom(
            nodeId,
            {
              type: "collab.awareness.remove",
              nodeId,
              spaceId: member.spaceId,
              clientIds: [member.clientId],
            },
            ws,
          );
        }
        this.broadcastPresenceState(nodeId, member.spaceId);
      }
    }
  }

  private async handleCollabSyncUpdate(
    ws: WsClientSocket,
    message: {
      nodeId: string;
      collabGeneration: number;
      update: string;
      seed?: boolean;
      contentVersion?: number;
    },
  ): Promise<void> {
    const session = this.clients.get(ws);
    if (!session || !this.collab) return;

    const bytes = decodeBase64Bytes(message.update, MAX_YJS_UPDATE_BYTES);
    if (!bytes) {
      this.safeSend(
        ws,
        JSON.stringify({
          type: "collab.error",
          nodeId: message.nodeId,
          code: "INVALID_UPDATE",
          message: "Malformed base64 update payload",
        } satisfies WsServerEvent),
      );
      return;
    }

    const result = await this.collab.pushDocUpdate(session.ctx, message.nodeId, bytes, {
      collabGeneration: message.collabGeneration,
      seed: message.seed,
      contentVersion: message.contentVersion,
    });

    if (!result.ok) {
      if (
        result.code === "FORBIDDEN" &&
        session.ctx.authType === "mcp-token" &&
        !(await isMcpTokenActive(this.db, session.ctx))
      ) {
        this.disconnectRevokedTokenSocket(ws, result.message);
        return;
      }
      this.safeSend(
        ws,
        JSON.stringify({
          type: "collab.error",
          nodeId: message.nodeId,
          code: result.code,
          message: result.message,
        } satisfies WsServerEvent),
      );
      return;
    }

    if (!this.clients.has(ws)) return;

    if (result.alreadySeeded) {
      this.safeSend(
        ws,
        JSON.stringify({
          type: "collab.sync.state",
          nodeId: result.nodeId,
          spaceId: result.spaceId,
          role: result.role,
          isLocked: result.isLocked,
          collabGeneration: result.collabGeneration,
          latestSeq: result.latestSeq,
          projectedSeq: result.projectedSeq,
          update: encodeBytesBase64(result.existingState),
          stateVector: encodeBytesBase64(result.existingStateVector),
          contentVersion: result.contentVersion,
          needsSeed: false,
          seedConflict: true,
        } satisfies WsServerEvent),
      );
      return;
    }

    const member = session.joinedNodes.get(message.nodeId);
    if (member && !message.seed) {
      this.markMemberEditing(member);
    }

    this.safeSend(
      ws,
      JSON.stringify({
        type: "collab.sync.ack",
        nodeId: result.nodeId,
        collabGeneration: result.collabGeneration,
        seq: result.seq,
      } satisfies WsServerEvent),
    );

    const updateEvent: Extract<WsServerEvent, { type: "collab.sync.update" }> = {
      type: "collab.sync.update",
      nodeId: result.nodeId,
      spaceId: result.spaceId,
      collabGeneration: result.collabGeneration,
      seq: result.seq,
      update: message.update,
      actorId: session.ctx.userId,
    };
    this.broadcastToNodeRoom(message.nodeId, updateEvent, ws);
    this.bufferForJoiningRoom(
      message.nodeId,
      {
        kind: "update",
        collabGeneration: result.collabGeneration,
        seq: result.seq,
        event: updateEvent,
      },
      ws,
    );
  }

  private handleCollabAwarenessUpdate(
    ws: WsClientSocket,
    message: { nodeId: string; update: string; clientId: number },
  ): void {
    const session = this.clients.get(ws);
    if (!session) return;
    if (message.update.length > MAX_AWARENESS_BASE64_LENGTH) return;

    const member = session.joinedNodes.get(message.nodeId);
    if (!member) return;

    const clientIdChanged = member.clientId !== message.clientId;
    member.clientId = message.clientId;
    member.lastAwarenessUpdate = message.update;
    member.lastActiveAt = Date.now();

    if (clientIdChanged) {
      this.broadcastPresenceState(message.nodeId, member.spaceId);
    }

    this.broadcastToNodeRoom(
      message.nodeId,
      {
        type: "collab.awareness.update",
        nodeId: message.nodeId,
        spaceId: member.spaceId,
        update: message.update,
      },
      ws,
    );
  }

  private handleCollabPresence(
    ws: WsClientSocket,
    message: {
      nodeId: string;
      state: CollabPresenceActivity;
      color?: string;
      clientId?: number;
    },
  ): void {
    const session = this.clients.get(ws);
    if (!session) return;

    const member = session.joinedNodes.get(message.nodeId);
    if (!member) return;

    let changed = false;
    if (message.color && message.color !== member.color) {
      member.color = message.color;
      changed = true;
    }
    if (message.clientId !== undefined && message.clientId !== member.clientId) {
      member.clientId = message.clientId;
      changed = true;
    }

    const effectiveState: CollabPresenceActivity =
      member.role === "viewer" ? "viewing" : message.state;
    member.lastActiveAt = Date.now();

    if (effectiveState === "editing") {
      this.markMemberEditing(member, changed);
    } else {
      this.clearEditingTimer(member);
      if (member.state !== "viewing") {
        member.state = "viewing";
        changed = true;
      }
      if (changed) {
        this.broadcastPresenceState(message.nodeId, member.spaceId);
      }
    }
  }

  private markMemberEditing(member: NodeRoomMember, forceBroadcast = false): void {
    const wasEditing = member.state === "editing";
    member.state = "editing";
    member.lastActiveAt = Date.now();
    this.clearEditingTimer(member);

    member.editingTimer = setTimeout(() => {
      member.editingTimer = undefined;
      if (member.state === "editing") {
        member.state = "viewing";
        this.broadcastPresenceState(member.nodeId, member.spaceId);
      }
    }, EDITING_IDLE_TIMEOUT_MS);
    member.editingTimer.unref();

    if (!wasEditing || forceBroadcast) {
      this.broadcastPresenceState(member.nodeId, member.spaceId);
    }
  }

  private clearEditingTimer(member: NodeRoomMember): void {
    if (member.editingTimer) {
      clearTimeout(member.editingTimer);
      member.editingTimer = undefined;
    }
  }

  private buildPresencePeers(nodeId: string): CollabPeerPresence[] {
    const peers: CollabPeerPresence[] = [];
    const room = this.nodeRooms.get(nodeId);
    if (room) {
      for (const ws of room) {
        const session = this.clients.get(ws);
        const member = session?.joinedNodes.get(nodeId);
        if (!session || !member) continue;
        peers.push({
          clientKey: session.clientKey,
          userId: session.ctx.userId,
          name: resolveDisplayName(session.ctx),
          email: session.ctx.userEmail,
          color: member.color,
          actorType: session.ctx.actorType,
          actorLabel: session.ctx.tokenName,
          state: member.state,
          lastActiveAt: member.lastActiveAt,
          clientId: member.clientId,
        });
      }
    }

    const agents = this.agentPresences.get(nodeId);
    if (agents) {
      for (const entry of agents.values()) {
        peers.push(entry.peer);
      }
    }

    return peers;
  }

  private broadcastPresenceState(nodeId: string, spaceId: string): void {
    const room = this.nodeRooms.get(nodeId);
    if (!room || room.size === 0) return;

    const event: WsServerEvent = {
      type: "collab.presence.state",
      nodeId,
      spaceId,
      peers: this.buildPresencePeers(nodeId),
    };
    this.broadcastToNodeRoom(nodeId, event);
  }

  private broadcastToNodeRoom(
    nodeId: string,
    event: WsServerEvent,
    exclude?: WsClientSocket,
  ): void {
    const room = this.nodeRooms.get(nodeId);
    if (!room || room.size === 0) return;
    const payload = JSON.stringify(event);
    for (const ws of [...room]) {
      if (ws === exclude) continue;
      const session = this.clients.get(ws);
      if (session && isTokenExpiredLocally(session.ctx)) {
        this.disconnectRevokedTokenSocket(ws, "MCP token expired");
        continue;
      }
      this.safeSend(ws, payload);
    }
  }

  publish(event: WsServerEvent, opts?: { targetUserIds?: string[] }): void {
    if (event.type === "collab.sync.reset") {
      this.broadcastToNodeRoom(event.nodeId, event);
      this.bufferForJoiningRoom(event.nodeId, {
        kind: "reset",
        collabGeneration: event.collabGeneration,
        event,
      });
      return;
    }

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
          if (isTokenExpiredLocally(session.ctx)) {
            this.disconnectRevokedTokenSocket(ws, "MCP token expired");
            continue;
          }
          if ("spaceId" in event && event.spaceId && !canAccessSpace(session.ctx, event.spaceId)) {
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
        const session = this.clients.get(ws);
        if (session && isTokenExpiredLocally(session.ctx)) {
          this.disconnectRevokedTokenSocket(ws, "MCP token expired");
          continue;
        }
        this.safeSend(ws, payload);
      }
      return;
    }

    if (!("spaceId" in event) || !event.spaceId) return;

    const subSet = this.spaceSubscribers.get(event.spaceId);
    if (!subSet) return;

    for (const ws of [...subSet]) {
      const session = this.clients.get(ws);
      if (!session) continue;
      if (isTokenExpiredLocally(session.ctx)) {
        this.disconnectRevokedTokenSocket(ws, "MCP token expired");
        continue;
      }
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

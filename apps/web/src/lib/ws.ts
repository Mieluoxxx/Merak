import {
  API_ROUTES,
  COLLAB_BIN_MAGIC,
  COLLAB_BIN_OP,
  type CollabPeerPresence,
  type CollabPresenceActivity,
  type DecodedServerBinaryFrame,
  decodeServerBinaryFrame,
  type NodeDetailDto,
  wsClientMessageSchema,
  wsServerEventSchema,
  type WsClientMessage,
  type WsServerEvent,
} from "@merak/shared";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { workspaceQueryKeys } from "../features/api/workspace-api.js";
import type { StaleConflictEvent } from "../layout/StaleConflictBanner.js";
import { collabDocCache } from "./collab-cache.js";
import { useRealtimeStore, type WsConnectionState } from "./realtime-store.js";
import { resolveWsBaseUrl } from "./runtime-config.js";

export {
  StaleConflictBanner,
  type StaleConflictBannerProps,
  type StaleConflictEvent,
} from "../layout/StaleConflictBanner.js";
export { useRealtimeStore, type WsConnectionState } from "./realtime-store.js";

export interface WebSocketLike {
  readonly readyState: number;
  binaryType?: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  send(data: string | Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

const WS_CONNECTING = 0;
const WS_OPEN = 1;

interface PendingCollabItem {
  bytes: Uint8Array;
  inFlight: boolean;
  batchId: number;
}

interface PendingCollabQueueEntry {
  collabGeneration: number;
  items: PendingCollabItem[];
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export interface MerakWsClientOptions {
  url?: string;
  resolveUrl?: () => Promise<string> | string;
  heartbeatIntervalMs?: number;
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  createWebSocket?: WebSocketFactory;
}

export function resolveWsUrl(path: string = API_ROUTES.ws): string {
  return resolveWsBaseUrl(path);
}

export function computeReconnectDelay(
  attempt: number,
  baseDelayMs = 500,
  maxDelayMs = 30_000,
  jitterRatio = 0,
): number {
  const safeAttempt = Math.max(0, attempt);
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** safeAttempt);
  if (jitterRatio <= 0) return exp;
  const jitter = exp * jitterRatio * Math.random();
  return Math.round(Math.min(maxDelayMs, exp + jitter));
}

export class MerakWsClient {
  private readonly url: string;
  private readonly resolveUrl?: () => Promise<string> | string;
  private readonly heartbeatIntervalMs: number;
  private readonly baseReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly createWebSocket: WebSocketFactory;

  private socket: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private manuallyClosed = false;
  private connectToken = 0;
  private pendingResolve = false;
  private state: WsConnectionState = "idle";

  private readonly subscribedSpaces = new Set<string>();
  private readonly eventListeners = new Set<(event: WsServerEvent) => void>();
  private readonly binaryListeners = new Set<(frame: DecodedServerBinaryFrame) => void>();
  private readonly stateListeners = new Set<(state: WsConnectionState) => void>();
  private readonly activeCollabGenerations = new Map<string, number>();
  private readonly pendingCollabUpdates = new Map<string, PendingCollabQueueEntry>();
  private readonly nodeToRoomAlias = new Map<string, number>();
  private readonly roomAliasToNode = new Map<number, string>();
  private nextBatchId = 1;

  constructor(options: MerakWsClientOptions = {}) {
    this.url = options.url ?? resolveWsUrl(API_ROUTES.ws);
    this.resolveUrl = options.resolveUrl;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25_000;
    this.baseReconnectDelayMs = options.baseReconnectDelayMs ?? 500;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 30_000;
    this.createWebSocket =
      options.createWebSocket ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
  }

  getState(): WsConnectionState {
    return this.state;
  }

  getSubscribedSpaces(): string[] {
    return [...this.subscribedSpaces];
  }

  allocateBatchId(): number {
    const id = this.nextBatchId;
    this.nextBatchId = id >= 0x7fff_ffff ? 1 : id + 1;
    return id;
  }

  getRoomAlias(nodeId: string): number | null {
    return this.nodeToRoomAlias.get(nodeId) ?? null;
  }

  resolveNodeIdByAlias(roomAlias: number): string | null {
    return this.roomAliasToNode.get(roomAlias) ?? null;
  }

  setRoomAlias(nodeId: string, roomAlias: number): void {
    const prevAlias = this.nodeToRoomAlias.get(nodeId);
    if (prevAlias !== undefined && prevAlias !== roomAlias) {
      this.roomAliasToNode.delete(prevAlias);
    }
    this.nodeToRoomAlias.set(nodeId, roomAlias);
    this.roomAliasToNode.set(roomAlias, nodeId);
  }

  clearRoomAlias(nodeId: string): void {
    const prevAlias = this.nodeToRoomAlias.get(nodeId);
    if (prevAlias !== undefined) {
      this.nodeToRoomAlias.delete(nodeId);
      if (this.roomAliasToNode.get(prevAlias) === nodeId) {
        this.roomAliasToNode.delete(prevAlias);
      }
    }
  }

  connect(): void {
    if (
      this.socket &&
      (this.socket.readyState === WS_OPEN || this.socket.readyState === WS_CONNECTING)
    ) {
      return;
    }
    if (this.pendingResolve) return;
    this.manuallyClosed = false;
    this.clearReconnectTimer();
    this.setState(this.reconnectAttempt > 0 ? "reconnecting" : "connecting");

    const token = ++this.connectToken;
    if (!this.resolveUrl) {
      this.attachSocket(this.url);
      return;
    }

    this.pendingResolve = true;
    void Promise.resolve()
      .then(() => this.resolveUrl?.())
      .then(
        (resolvedUrl) => {
          this.pendingResolve = false;
          if (this.manuallyClosed || token !== this.connectToken) {
            return;
          }
          this.attachSocket(resolvedUrl || this.url);
        },
        () => {
          this.pendingResolve = false;
          if (this.manuallyClosed || token !== this.connectToken) {
            return;
          }
          this.scheduleReconnect();
        },
      );
  }

  private attachSocket(targetUrl: string): void {
    const ws = this.createWebSocket(targetUrl);
    ws.binaryType = "arraybuffer";
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.reconnectAttempt = 0;
      this.startHeartbeat();
      for (const spaceId of this.subscribedSpaces) {
        this.sendMessage({ type: "subscribe", spaceId });
      }
      // Transition to "open" FIRST so active room providers send collab.join before any updates flush.
      this.setState("open");
      this.flushBackgroundPendingCollabUpdates();
    };

    ws.onmessage = (msg) => {
      if (msg.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(msg.data);
        if (bytes.byteLength >= 4 && bytes[0] === COLLAB_BIN_MAGIC) {
          const frame = decodeServerBinaryFrame(bytes);
          if (!frame) return;
          this.handleBinaryQueueFrame(frame);
          for (const listener of this.binaryListeners) {
            listener(frame);
          }
        }
        return;
      }

      if (typeof msg.data !== "string") return;
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(msg.data);
      } catch {
        return;
      }
      const parsed = wsServerEventSchema.safeParse(parsedJson);
      if (!parsed.success) return;
      this.handleCollabQueueEvent(parsed.data);
      for (const listener of this.eventListeners) {
        listener(parsed.data);
      }
    };

    ws.onerror = () => {
      // onclose handles scheduling reconnects
    };

    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.stopHeartbeat();
      this.nodeToRoomAlias.clear();
      this.roomAliasToNode.clear();
      this.markPendingCollabNotInFlight();
      if (this.manuallyClosed) {
        this.setState("closed");
        return;
      }
      this.scheduleReconnect();
    };
  }

  disconnect(): void {
    this.connectToken += 1;
    this.pendingResolve = false;
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    const current = this.socket;
    this.socket = null;
    if (current) {
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;
      try {
        current.close(1000, "client disconnect");
      } catch {
        // ignore close errors on already-closing sockets
      }
    }
    this.nodeToRoomAlias.clear();
    this.roomAliasToNode.clear();
    this.pendingCollabUpdates.clear();
    this.activeCollabGenerations.clear();
    this.setState("closed");
  }

  setActiveCollabGeneration(nodeId: string, collabGeneration: number): void {
    this.activeCollabGenerations.set(nodeId, collabGeneration);
  }

  clearActiveCollabGeneration(nodeId: string): void {
    this.activeCollabGenerations.delete(nodeId);
  }

  getActiveCollabGeneration(nodeId: string): number | null {
    return this.activeCollabGenerations.get(nodeId) ?? null;
  }

  queueCollabUpdate(
    nodeId: string,
    collabGeneration: number,
    bytes: Uint8Array,
    inFlight: boolean,
    batchId = 0,
  ): void {
    const existing = this.pendingCollabUpdates.get(nodeId);
    if (!existing || collabGeneration > existing.collabGeneration) {
      this.pendingCollabUpdates.set(nodeId, {
        collabGeneration,
        items: [{ bytes, inFlight, batchId }],
      });
      return;
    }
    if (collabGeneration < existing.collabGeneration) {
      return;
    }
    existing.items.push({ bytes, inFlight, batchId });
  }

  hasPendingCollabUpdates(nodeId: string, collabGeneration?: number): boolean {
    const existing = this.pendingCollabUpdates.get(nodeId);
    if (!existing || existing.items.length === 0) return false;
    if (collabGeneration !== undefined && existing.collabGeneration !== collabGeneration) {
      return false;
    }
    return true;
  }

  getPendingCollabUpdate(nodeId: string, collabGeneration: number): Uint8Array | null {
    const existing = this.pendingCollabUpdates.get(nodeId);
    if (!existing || existing.collabGeneration !== collabGeneration || existing.items.length === 0) {
      return null;
    }
    if (existing.items.length === 1) {
      return existing.items[0]!.bytes;
    }
    return Y.mergeUpdates(existing.items.map((item) => item.bytes));
  }

  /**
   * Drains non-in-flight queued updates for a node (used by active providers right after collab.sync.state).
   */
  takeUnsentCollabUpdate(nodeId: string, collabGeneration: number): Uint8Array | null {
    const existing = this.pendingCollabUpdates.get(nodeId);
    if (!existing || existing.collabGeneration !== collabGeneration || existing.items.length === 0) {
      return null;
    }
    const unsent = existing.items.filter((item) => !item.inFlight);
    if (unsent.length === 0) return null;
    existing.items = existing.items.filter((item) => item.inFlight);
    if (existing.items.length === 0) {
      this.pendingCollabUpdates.delete(nodeId);
    }
    return unsent.length === 1
      ? unsent[0]!.bytes
      : Y.mergeUpdates(unsent.map((item) => item.bytes));
  }

  clearPendingCollabUpdates(nodeId: string, maxGeneration?: number): void {
    const existing = this.pendingCollabUpdates.get(nodeId);
    if (!existing) return;
    if (maxGeneration === undefined || existing.collabGeneration <= maxGeneration) {
      this.pendingCollabUpdates.delete(nodeId);
    }
  }

  private markPendingCollabNotInFlight(): void {
    for (const entry of this.pendingCollabUpdates.values()) {
      for (const item of entry.items) {
        item.inFlight = false;
      }
    }
  }

  /**
   * Flushes queued offline edits for background nodes that no longer have a mounted provider.
   * Currently mounted providers flush their own offline updates immediately after collab.sync.state.
   */
  private flushBackgroundPendingCollabUpdates(): void {
    for (const [nodeId, entry] of [...this.pendingCollabUpdates.entries()]) {
      if (this.activeCollabGenerations.has(nodeId)) {
        continue;
      }
      if (entry.items.length === 0) {
        this.pendingCollabUpdates.delete(nodeId);
        continue;
      }
      const merged =
        entry.items.length === 1
          ? entry.items[0]!.bytes
          : Y.mergeUpdates(entry.items.map((item) => item.bytes));
      const sent = this.sendMessage({
        type: "collab.sync.update",
        nodeId,
        collabGeneration: entry.collabGeneration,
        update: encodeBytesToBase64(merged),
      });
      entry.items = [{ bytes: merged, inFlight: sent, batchId: 0 }];
    }
  }

  private handleBinaryQueueFrame(frame: DecodedServerBinaryFrame): void {
    if (frame.op !== COLLAB_BIN_OP.DOC_ACK) return;
    const nodeId = this.roomAliasToNode.get(frame.roomAlias);
    if (!nodeId) return;
    const entry = this.pendingCollabUpdates.get(nodeId);
    if (!entry || entry.collabGeneration !== frame.collabGeneration) return;

    if (frame.batchId > 0) {
      const idx = entry.items.findIndex((item) => item.batchId === frame.batchId);
      if (idx >= 0) {
        entry.items.splice(idx, 1);
      } else {
        const fallbackIdx = entry.items.findIndex((item) => item.inFlight);
        if (fallbackIdx >= 0) entry.items.splice(fallbackIdx, 1);
      }
    } else {
      const idx = entry.items.findIndex((item) => item.inFlight);
      if (idx >= 0) entry.items.splice(idx, 1);
    }

    if (entry.items.length === 0) {
      this.pendingCollabUpdates.delete(nodeId);
    }
  }

  private handleCollabQueueEvent(event: WsServerEvent): void {
    if (event.type === "collab.sync.state") {
      if (event.roomAlias) {
        this.setRoomAlias(event.nodeId, event.roomAlias);
      }
      return;
    }

    if (event.type === "collab.sync.ack") {
      const entry = this.pendingCollabUpdates.get(event.nodeId);
      if (!entry || entry.collabGeneration !== event.collabGeneration) return;
      const idx = entry.items.findIndex((item) => item.inFlight);
      if (idx >= 0) {
        entry.items.splice(idx, 1);
      }
      if (entry.items.length === 0) {
        this.pendingCollabUpdates.delete(event.nodeId);
      }
      return;
    }

    if (event.type === "collab.error") {
      if (
        event.code === "STALE_GENERATION" ||
        event.code === "FORBIDDEN" ||
        event.code === "NODE_LOCKED" ||
        event.code === "READ_ONLY" ||
        event.code === "NOT_FOUND"
      ) {
        this.pendingCollabUpdates.delete(event.nodeId);
      }
    }
  }

  subscribe(spaceId: string): void {
    if (!spaceId) return;
    if (this.subscribedSpaces.has(spaceId)) return;
    this.subscribedSpaces.add(spaceId);
    this.sendMessage({ type: "subscribe", spaceId });
  }

  unsubscribe(spaceId: string): void {
    if (!this.subscribedSpaces.has(spaceId)) return;
    this.subscribedSpaces.delete(spaceId);
    this.sendMessage({ type: "unsubscribe", spaceId });
  }

  setSubscriptions(spaceIds: readonly string[]): void {
    const next = new Set(spaceIds.filter(Boolean));
    for (const currentId of [...this.subscribedSpaces]) {
      if (!next.has(currentId)) {
        this.unsubscribe(currentId);
      }
    }
    for (const nextId of next) {
      if (!this.subscribedSpaces.has(nextId)) {
        this.subscribe(nextId);
      }
    }
  }

  onEvent(listener: (event: WsServerEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onBinaryFrame(listener: (frame: DecodedServerBinaryFrame) => void): () => void {
    this.binaryListeners.add(listener);
    return () => {
      this.binaryListeners.delete(listener);
    };
  }

  onStateChange(listener: (state: WsConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  sendBinary(bytes: Uint8Array): boolean {
    if (!this.socket || this.socket.readyState !== WS_OPEN) return false;
    try {
      this.socket.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  sendMessage(message: WsClientMessage): boolean {
    const validated = wsClientMessageSchema.safeParse(message);
    if (!validated.success) return false;
    if (!this.socket || this.socket.readyState !== WS_OPEN) return false;
    try {
      this.socket.send(JSON.stringify(validated.data));
      return true;
    } catch {
      return false;
    }
  }

  private setState(next: WsConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.stateListeners) {
      listener(next);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      this.sendMessage({ type: "ping" });
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = computeReconnectDelay(
      this.reconnectAttempt,
      this.baseReconnectDelayMs,
      this.maxReconnectDelayMs,
    );
    this.reconnectAttempt += 1;
    this.setState("reconnecting");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manuallyClosed) {
        this.connect();
      }
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

export interface EditingSessionContext {
  editingNodeId?: string | null;
  editingNodeType?: "doc" | "excalidraw" | "html" | "canvas" | "folder" | null;
  localVersion?: number | null;
  isDirty?: boolean;
  currentUserId?: string | null;
  currentUserName?: string | null;
  currentUserEmail?: string | null;
}

export function detectStaleConflict(
  event: WsServerEvent,
  editing: EditingSessionContext,
): StaleConflictEvent | null {
  if (!editing.editingNodeId) return null;

  if (event.type === "node.deleted" && event.nodeId === editing.editingNodeId) {
    if (
      event.actorType !== "agent" &&
      editing.currentUserId &&
      event.actorId === editing.currentUserId
    ) {
      return null;
    }
    return event;
  }

  if (event.type === "node.updated" && event.nodeId === editing.editingNodeId) {
    // CRDT content projections resolve via Yjs rather than stale-conflict banners.
    if (event.source === "collab") {
      return null;
    }
    if (
      event.actorType !== "agent" &&
      editing.currentUserId &&
      event.actorId === editing.currentUserId
    ) {
      return null;
    }
    const isRemoteNewer =
      editing.localVersion == null ? true : event.version > editing.localVersion;
    if (editing.isDirty && isRemoteNewer && editing.editingNodeType !== "doc") {
      return event;
    }
  }

  return null;
}

export function invalidateQueriesForWsEvent(
  queryClient: Pick<QueryClient, "invalidateQueries">,
  event: WsServerEvent,
  options?: { skipNodeInvalidationId?: string | null },
): void {
  switch (event.type) {
    case "node.created":
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(event.spaceId) });
      break;
    case "node.updated":
      // Collab content projections never change tree titles, icons, or hierarchy; skip tree refetch.
      if (event.source !== "collab") {
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(event.spaceId) });
      }
      if (options?.skipNodeInvalidationId !== event.nodeId) {
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.node(event.nodeId) });
      }
      break;
    case "node.deleted":
      collabDocCache.evict(event.nodeId);
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(event.spaceId) });
      if (options?.skipNodeInvalidationId !== event.nodeId) {
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.node(event.nodeId) });
      }
      break;
    case "tree.changed":
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(event.spaceId) });
      break;
    case "space.changed":
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.spaces() });
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(event.spaceId) });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.spaceMembers(event.spaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.spaceInvites(event.spaceId),
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.adminInviteCodes(),
      });
      break;
    case "media.created":
    case "media.deleted":
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.media() });
      break;
    case "comment.changed":
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.comments(event.nodeId) });
      break;
  }
}

export interface CollabCurrentUser {
  id: string;
  name: string;
  email?: string;
}

export interface WorkspaceRealtimeContextValue {
  wsClient: MerakWsClient | null;
  currentUser: CollabCurrentUser | null;
  activeNodeId: string | null;
  reportPresenceActivity: (nodeId: string, state: CollabPresenceActivity) => void;
  requestNodeResync: (nodeId: string) => void;
}

export const WorkspaceRealtimeContext = createContext<WorkspaceRealtimeContextValue>({
  wsClient: null,
  currentUser: null,
  activeNodeId: null,
  reportPresenceActivity: () => {},
  requestNodeResync: () => {},
});

export function useWorkspaceRealtimeContext(): WorkspaceRealtimeContextValue {
  return useContext(WorkspaceRealtimeContext);
}

export interface UseWorkspaceRealtimeOptions extends EditingSessionContext {
  spaceIds: readonly string[];
  enabled?: boolean;
  url?: string;
  resolveUrl?: () => Promise<string> | string;
  onEvent?: (event: WsServerEvent) => void;
  onReloadNode?: (nodeId: string) => void | Promise<void>;
  onCollabReset?: (nodeId: string, event: Extract<WsServerEvent, { type: "collab.sync.reset" }>) => void;
}

export interface UseWorkspaceRealtimeResult {
  wsClient: MerakWsClient | null;
  dismissConflict: () => void;
  reloadRemote: () => Promise<void>;
  reportPresenceActivity: (nodeId: string, state: CollabPresenceActivity) => void;
}

export function useWorkspaceRealtime(
  options: UseWorkspaceRealtimeOptions,
): UseWorkspaceRealtimeResult {
  const {
    spaceIds,
    enabled = true,
    url,
    resolveUrl,
    editingNodeId = null,
    editingNodeType = null,
    localVersion = null,
    isDirty = false,
    currentUserId = null,
    currentUserName = null,
    currentUserEmail = null,
    onEvent,
    onReloadNode,
    onCollabReset,
  } = options;

  const queryClient = useQueryClient();
  const [wsClient, setWsClient] = useState<MerakWsClient | null>(null);

  const clientRef = useRef<MerakWsClient | null>(null);
  const editingRef = useRef<EditingSessionContext>({
    editingNodeId,
    editingNodeType,
    localVersion,
    isDirty,
    currentUserId,
    currentUserName,
    currentUserEmail,
  });
  const onEventRef = useRef(onEvent);
  const onCollabResetRef = useRef(onCollabReset);
  const resolveUrlRef = useRef(resolveUrl);

  editingRef.current = {
    editingNodeId,
    editingNodeType,
    localVersion,
    isDirty,
    currentUserId,
    currentUserName,
    currentUserEmail,
  };
  onEventRef.current = onEvent;
  onCollabResetRef.current = onCollabReset;
  resolveUrlRef.current = resolveUrl;
  const hasResolveUrl = Boolean(resolveUrl);

  // Clear conflict and stale peers when navigating to a different node without re-rendering host shell.
  useEffect(() => {
    useRealtimeStore.getState().clearConflictIfDifferentNode(editingNodeId);
  }, [editingNodeId]);

  const stableSpaceKey = useMemo(() => [...new Set(spaceIds)].sort().join("|"), [spaceIds]);

  useEffect(() => {
    if (!enabled) {
      useRealtimeStore.getState().setConnectionState("idle");
      useRealtimeStore.getState().setActiveNodePeers([]);
      setWsClient(null);
      return;
    }

    const client = new MerakWsClient({
      url,
      resolveUrl: hasResolveUrl
        ? () => resolveUrlRef.current?.() ?? url ?? resolveWsUrl(API_ROUTES.ws)
        : undefined,
    });
    clientRef.current = client;
    setWsClient(client);

    const unsubState = client.onStateChange((state) => {
      const store = useRealtimeStore.getState();
      store.setConnectionState(state);
      if (state !== "open") {
        store.setActiveNodePeers([]);
      }
    });

    const unsubEvent = client.onEvent((event) => {
      if (event.type === "pong") {
        return;
      }

      if (event.type === "collab.presence.state") {
        if (event.nodeId === editingRef.current.editingNodeId) {
          useRealtimeStore.getState().setActiveNodePeers(event.peers);
        }
        onEventRef.current?.(event);
        return;
      }

      if (event.type === "collab.sync.reset") {
        const activeGen = client.getActiveCollabGeneration(event.nodeId);
        if (activeGen !== null && event.collabGeneration <= activeGen) {
          onEventRef.current?.(event);
          return;
        }
        collabDocCache.evict(event.nodeId);
        client.clearPendingCollabUpdates(event.nodeId, event.collabGeneration - 1);
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.node(event.nodeId) });
        if (event.nodeId === editingRef.current.editingNodeId) {
          onCollabResetRef.current?.(event.nodeId, event);
        }
        onEventRef.current?.(event);
        return;
      }

      if (
        event.type === "collab.sync.state" ||
        event.type === "collab.sync.update" ||
        event.type === "collab.sync.ack" ||
        event.type === "collab.awareness.update" ||
        event.type === "collab.awareness.remove" ||
        event.type === "collab.error"
      ) {
        onEventRef.current?.(event);
        return;
      }

      const conflict = detectStaleConflict(event, editingRef.current);
      const isOwnNodeUpdate =
        event.type === "node.updated" &&
        event.nodeId === editingRef.current.editingNodeId &&
        Boolean(editingRef.current.currentUserId) &&
        event.actorId === editingRef.current.currentUserId;
      const isActiveCollabProjection =
        event.type === "node.updated" &&
        event.nodeId === editingRef.current.editingNodeId &&
        event.source === "collab";

      if (conflict) {
        useRealtimeStore.getState().setConflictEvent(conflict);
        invalidateQueriesForWsEvent(queryClient, event, {
          skipNodeInvalidationId: conflict.nodeId,
        });
      } else if (isOwnNodeUpdate || isActiveCollabProjection) {
        if (event.type === "node.updated") {
          queryClient.setQueryData<NodeDetailDto | null>(
            workspaceQueryKeys.node(event.nodeId),
            (prev) =>
              prev && event.version > prev.version
                ? { ...prev, version: event.version }
                : prev,
          );
        }
        invalidateQueriesForWsEvent(queryClient, event, {
          skipNodeInvalidationId: event.nodeId,
        });
      } else {
        invalidateQueriesForWsEvent(queryClient, event);
      }
      onEventRef.current?.(event);
    });

    client.setSubscriptions(stableSpaceKey ? stableSpaceKey.split("|") : []);
    client.connect();

    return () => {
      unsubEvent();
      unsubState();
      client.disconnect();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
      setWsClient((prev) => (prev === client ? null : prev));
    };
  }, [enabled, hasResolveUrl, url, queryClient]);

  useEffect(() => {
    if (!enabled || !clientRef.current) return;
    clientRef.current.setSubscriptions(stableSpaceKey ? stableSpaceKey.split("|") : []);
  }, [enabled, stableSpaceKey]);

  const dismissConflict = useCallback(() => {
    useRealtimeStore.getState().setConflictEvent(null);
  }, []);

  const reloadRemote = useCallback(async () => {
    const current = useRealtimeStore.getState().conflictEvent;
    useRealtimeStore.getState().setConflictEvent(null);
    if (!current) return;

    await Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(current.spaceId) }),
      queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.node(current.nodeId) }),
    ]);
    await onReloadNode?.(current.nodeId);
  }, [onReloadNode, queryClient]);

  const reportPresenceActivity = useCallback(
    (nodeId: string, state: CollabPresenceActivity) => {
      if (!nodeId || !clientRef.current) return;
      clientRef.current.sendMessage({
        type: "collab.presence",
        nodeId,
        state,
      });
    },
    [],
  );

  return {
    wsClient,
    dismissConflict,
    reloadRemote,
    reportPresenceActivity,
  };
}

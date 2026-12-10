import {
  COLLAB_BIN_OP,
  type DecodedServerBinaryFrame,
  encodeAwarenessPutFrame,
  encodeDocUpdateFrame,
  type SpaceMemberRole,
  type WsServerEvent,
} from "@merak/shared";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { collabDocCache } from "./collab-cache.js";
import type { MerakWsClient } from "./ws.js";

const COLLAB_COLORS = [
  "#2563eb",
  "#9333ea",
  "#db2777",
  "#ea580c",
  "#16a34a",
  "#0891b2",
  "#ca8a04",
  "#dc2626",
] as const;

export function getCollabColorForUser(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  }
  return COLLAB_COLORS[Math.abs(hash) % COLLAB_COLORS.length]!;
}

const REMOTE_YJS_ORIGIN = "merak:remote-yjs";
const SEED_YJS_ORIGIN = "merak:seed-yjs";
const LOCAL_HYDRATE_ORIGIN = "merak:local-hydrate";
const AWARENESS_THROTTLE_MS = 50;
const EDITING_PRESENCE_THROTTLE_MS = 1_500;
const UPDATE_MICRO_BATCH_MS = 16;

function encodeUint8ArrayBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export interface MerakYjsProviderOptions {
  wsClient: MerakWsClient;
  nodeId: string;
  user: {
    id: string;
    name: string;
    color: string;
  };
  readOnly: boolean;
  onSeedConflict?: () => void;
  onGenerationReset?: () => void;
  onCollabFallback?: (reason: string) => void;
  onCollabError?: (code: string, message: string) => void;
}

export interface MerakYjsConnectHandlers {
  onSeedNeeded: (info: {
    collabGeneration: number;
    contentVersion: number;
    seedContent?: string;
    serverReadOnly: boolean;
  }) => void;
  onReadyForEditChange?: (ready: boolean) => void;
  onWarmCacheLoaded?: () => void;
  onSynced?: (info: {
    fromServer: boolean;
    needsSeed: boolean;
    collabGeneration: number;
    latestSeq: number;
    projectedSeq: number;
    hadPendingOffline: boolean;
    isLocked: boolean;
    role: SpaceMemberRole;
  }) => void;
  onCommittedSeq?: (info: { collabGeneration: number; seq: number }) => void;
  onRemoteUpdateApplied?: (info: { collabGeneration: number; seq: number }) => void;
}

export class MerakYjsProvider {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;

  private readonly wsClient: MerakWsClient;
  private readonly nodeId: string;
  private readonly user: { id: string; name: string; color: string };
  private readOnly: boolean;
  private serverReadOnly = false;
  private readonly onSeedConflict?: () => void;
  private readonly onGenerationReset?: () => void;
  private readonly onCollabFallback?: (reason: string) => void;
  private readonly onCollabError?: (code: string, message: string) => void;
  private handlers: MerakYjsConnectHandlers | null = null;
  private pendingAckWaiters: Array<(ok: boolean) => void> = [];

  private connected = false;
  private destroyed = false;
  private hasServerState = false;
  private loadedFromCache = false;
  private shouldEvictOnDestroy = false;
  private awaitingSeedAck = false;
  private hasSyncedOnce = false;
  private collabGeneration: number | null = null;
  private latestSeq = 0;
  private roomAlias: number | null = null;
  private locallyHydratedWithoutServerState = false;
  private isSuppressingLocalUpdates = false;
  private isApplyingRemote = false;

  // Leading-edge 0ms + 16ms adaptive micro-batching for rapid local edits.
  private pendingMicroBatch: Uint8Array[] = [];
  private microBatchTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDirectSendAt = 0;

  private pendingAwarenessTimer: ReturnType<typeof setTimeout> | null = null;
  private lastEditingPingAt = 0;
  private unsubEvents: (() => void) | null = null;
  private unsubBinary: (() => void) | null = null;
  private unsubState: (() => void) | null = null;
  private boundPageHide: (() => void) | null = null;
  private boundWindowBlur: (() => void) | null = null;
  private boundVisibilityChange: (() => void) | null = null;

  constructor(options: MerakYjsProviderOptions) {
    this.wsClient = options.wsClient;
    this.nodeId = options.nodeId;
    this.user = options.user;
    this.readOnly = options.readOnly;
    this.onSeedConflict = options.onSeedConflict;
    this.onGenerationReset = options.onGenerationReset;
    this.onCollabFallback = options.onCollabFallback;
    this.onCollabError = options.onCollabError;

    const acquired = collabDocCache.acquire(options.nodeId);
    this.doc = acquired.doc;
    if (acquired.fromCache && acquired.collabGeneration > 0) {
      this.loadedFromCache = true;
      this.hasServerState = true;
      this.collabGeneration = acquired.collabGeneration;
      this.latestSeq = acquired.latestSeq;
    }

    this.awareness = new Awareness(this.doc);
    this.awareness.setLocalStateField("user", {
      id: this.user.id,
      name: this.user.name,
      color: this.user.color,
    });

    this.doc.on("update", this.handleDocUpdate);
    // Subscribe to "update" (not "change") so y-protocols 15s keepalive pings are broadcast.
    this.awareness.on("update", this.handleAwarenessUpdate);
  }

  connect(handlers: MerakYjsConnectHandlers): void {
    if (this.destroyed) return;
    this.handlers = handlers;
    if (this.connected) return;
    this.connected = true;

    this.unsubEvents = this.wsClient.onEvent(this.handleWsEvent);
    this.unsubBinary = this.wsClient.onBinaryFrame(this.handleBinaryFrame);
    this.unsubState = this.wsClient.onStateChange((state) => {
      if (state === "open") {
        this.joinRoom();
      } else if (state === "reconnecting" || state === "closed") {
        this.roomAlias = null;
        this.flushMicroBatch();
        this.resolvePendingAckWaiters(false);
      }
    });

    if (typeof window !== "undefined") {
      this.boundPageHide = () => {
        this.clearCursor();
        this.flushMicroBatch();
        if (this.hasServerState && this.collabGeneration !== null) {
          collabDocCache.persistSnapshot(this.nodeId, this.doc, this.collabGeneration, this.latestSeq);
        }
        this.sendLeave();
      };
      this.boundWindowBlur = () => {
        this.clearCursor();
      };
      this.boundVisibilityChange = () => {
        if (document.visibilityState === "hidden") {
          this.clearCursor();
        }
      };
      window.addEventListener("pagehide", this.boundPageHide);
      window.addEventListener("blur", this.boundWindowBlur);
      document.addEventListener("visibilitychange", this.boundVisibilityChange);
    }

    // On RAM miss, try a quick local IndexedDB hydration before joining so reconnect/refresh sends a delta stateVector.
    if (!this.loadedFromCache) {
      void collabDocCache.loadFromIdb(this.nodeId).then((idb) => {
        if (this.destroyed) return;
        if (idb && !this.hasSyncedOnce && !this.hasServerState && idb.collabGeneration > 0) {
          this.isSuppressingLocalUpdates = true;
          try {
            Y.applyUpdateV2(this.doc, idb.stateV2, LOCAL_HYDRATE_ORIGIN);
            this.loadedFromCache = true;
            this.hasServerState = true;
            this.collabGeneration = idb.collabGeneration;
            this.latestSeq = idb.latestSeq;
            this.handlers?.onWarmCacheLoaded?.();
          } catch {
            collabDocCache.evict(this.nodeId);
          } finally {
            this.isSuppressingLocalUpdates = false;
          }
        }
        if (this.wsClient.getState() === "open") {
          this.joinRoom();
        }
      });
      return;
    }

    if (this.wsClient.getState() === "open") {
      this.joinRoom();
    }
  }

  get applyingRemote(): boolean {
    return this.isApplyingRemote;
  }

  get synced(): boolean {
    return this.hasSyncedOnce;
  }

  get warmFromCache(): boolean {
    return this.loadedFromCache;
  }

  get readyForEdit(): boolean {
    return (
      this.hasSyncedOnce &&
      this.hasServerState &&
      !this.awaitingSeedAck &&
      !this.locallyHydratedWithoutServerState &&
      !this.serverReadOnly
    );
  }

  get isOnline(): boolean {
    return this.wsClient.getState() === "open";
  }

  get hasPendingUpdates(): boolean {
    return (
      this.pendingMicroBatch.length > 0 ||
      this.wsClient.hasPendingCollabUpdates(this.nodeId)
    );
  }

  waitForPendingAck(timeoutMs = 3_000): Promise<boolean> {
    this.flushMicroBatch();
    if (this.destroyed || !this.isOnline) {
      return Promise.resolve(false);
    }
    if (!this.hasPendingUpdates) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        const idx = this.pendingAckWaiters.indexOf(done);
        if (idx >= 0) this.pendingAckWaiters.splice(idx, 1);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      this.pendingAckWaiters.push(done);
    });
  }

  private resolvePendingAckWaiters(ok: boolean): void {
    if (this.pendingAckWaiters.length === 0) return;
    const waiters = this.pendingAckWaiters.splice(0, this.pendingAckWaiters.length);
    for (const resolve of waiters) {
      resolve(ok);
    }
  }

  get generation(): number | null {
    return this.collabGeneration;
  }

  get seq(): number {
    return this.latestSeq;
  }

  setReadOnly(readOnly: boolean): void {
    const wasReadOnly = this.readOnly;
    this.readOnly = readOnly;
    if (readOnly) {
      this.serverReadOnly = true;
      this.notifyReadyForEdit();
      return;
    }
    if (wasReadOnly && !readOnly && !this.destroyed && this.connected && this.hasSyncedOnce) {
      if (!this.hasServerState || this.locallyHydratedWithoutServerState) {
        this.notifyReadyForEdit();
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onSeedConflict?.();
      } else if (this.serverReadOnly) {
        this.joinRoom();
      }
    }
  }

  private notifyReadyForEdit(): void {
    this.handlers?.onReadyForEditChange?.(this.readyForEdit);
  }

  runLocalHydration(fn: () => void): void {
    if (this.destroyed) return;
    this.isSuppressingLocalUpdates = true;
    try {
      fn();
      this.locallyHydratedWithoutServerState = true;
      this.hasServerState = false;
      this.awaitingSeedAck = false;
    } finally {
      this.isSuppressingLocalUpdates = false;
    }
  }

  runSeeding(fn: () => void, collabGeneration: number, contentVersion: number): void {
    if (this.destroyed || this.readOnly || this.serverReadOnly) return;
    this.isSuppressingLocalUpdates = true;
    try {
      fn();
    } finally {
      this.isSuppressingLocalUpdates = false;
    }
    const fullUpdate = Y.encodeStateAsUpdate(this.doc);
    this.collabGeneration = collabGeneration;
    this.wsClient.setActiveCollabGeneration(this.nodeId, collabGeneration);
    // Keep editing disabled until the server acknowledges the seed update.
    this.hasServerState = false;
    this.awaitingSeedAck = true;
    this.locallyHydratedWithoutServerState = false;
    this.notifyReadyForEdit();
    this.wsClient.sendMessage({
      type: "collab.sync.update",
      nodeId: this.nodeId,
      collabGeneration,
      contentVersion,
      update: encodeUint8ArrayBase64(fullUpdate),
      seed: true,
    });
  }

  clearCursor(): void {
    if (this.destroyed) return;
    this.awareness.setLocalStateField("cursor", null);
  }

  reportEditing(): void {
    if (this.destroyed || this.readOnly) return;
    const now = Date.now();
    if (now - this.lastEditingPingAt < EDITING_PRESENCE_THROTTLE_MS) return;
    this.lastEditingPingAt = now;
    this.wsClient.sendMessage({
      type: "collab.presence",
      nodeId: this.nodeId,
      state: "editing",
      color: this.user.color,
      clientId: this.doc.clientID,
    });
  }

  reportViewing(): void {
    if (this.destroyed) return;
    this.flushMicroBatch();
    this.lastEditingPingAt = 0;
    this.wsClient.sendMessage({
      type: "collab.presence",
      nodeId: this.nodeId,
      state: "viewing",
      color: this.user.color,
      clientId: this.doc.clientID,
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.flushMicroBatch();
    this.destroyed = true;

    if (this.microBatchTimer !== null) {
      clearTimeout(this.microBatchTimer);
      this.microBatchTimer = null;
    }
    if (this.pendingAwarenessTimer !== null) {
      clearTimeout(this.pendingAwarenessTimer);
      this.pendingAwarenessTimer = null;
    }

    if (this.boundPageHide && typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.boundPageHide);
      this.boundPageHide = null;
    }
    if (this.boundWindowBlur && typeof window !== "undefined") {
      window.removeEventListener("blur", this.boundWindowBlur);
      this.boundWindowBlur = null;
    }
    if (this.boundVisibilityChange && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.boundVisibilityChange);
      this.boundVisibilityChange = null;
    }

    this.unsubEvents?.();
    this.unsubEvents = null;
    this.unsubBinary?.();
    this.unsubBinary = null;
    this.unsubState?.();
    this.unsubState = null;
    this.handlers = null;
    this.resolvePendingAckWaiters(false);

    this.doc.off("update", this.handleDocUpdate);
    this.awareness.off("update", this.handleAwarenessUpdate);

    if (this.connected) {
      this.sendLeave();
    }
    this.wsClient.clearActiveCollabGeneration(this.nodeId);
    this.wsClient.clearRoomAlias(this.nodeId);
    removeAwarenessStates(this.awareness, [this.doc.clientID], "local");
    this.awareness.destroy();

    if (
      !this.shouldEvictOnDestroy &&
      this.hasServerState &&
      !this.locallyHydratedWithoutServerState &&
      !this.awaitingSeedAck &&
      this.collabGeneration !== null &&
      this.collabGeneration > 0
    ) {
      collabDocCache.release(this.nodeId, this.doc, this.collabGeneration, this.latestSeq);
    } else {
      collabDocCache.evict(this.nodeId);
      this.doc.destroy();
    }
  }

  private joinRoom(): void {
    if (this.destroyed) return;
    const stateVector =
      this.hasServerState && !this.locallyHydratedWithoutServerState
        ? encodeUint8ArrayBase64(Y.encodeStateVector(this.doc))
        : undefined;

    this.wsClient.sendMessage({
      type: "collab.join",
      nodeId: this.nodeId,
      ...(stateVector ? { stateVector } : {}),
      ...(this.collabGeneration !== null ? { collabGeneration: this.collabGeneration } : {}),
      color: this.user.color,
      clientId: this.doc.clientID,
      binary: true,
    });
  }

  private sendLeave(): void {
    this.wsClient.sendMessage({
      type: "collab.leave",
      nodeId: this.nodeId,
    });
  }

  private sendDocUpdatePayload(bytes: Uint8Array, collabGeneration: number): boolean {
    const alias = this.roomAlias ?? this.wsClient.getRoomAlias(this.nodeId);
    let sent = false;
    let batchId = 0;

    if (alias !== null && alias > 0) {
      batchId = this.wsClient.allocateBatchId();
      const frame = encodeDocUpdateFrame(alias, collabGeneration, batchId, bytes, false);
      sent = this.wsClient.sendBinary(frame);
    } else {
      sent = this.wsClient.sendMessage({
        type: "collab.sync.update",
        nodeId: this.nodeId,
        collabGeneration,
        update: encodeUint8ArrayBase64(bytes),
      });
    }

    this.wsClient.queueCollabUpdate(this.nodeId, collabGeneration, bytes, sent, batchId);
    return sent;
  }

  private flushMicroBatch(): void {
    if (this.microBatchTimer !== null) {
      clearTimeout(this.microBatchTimer);
      this.microBatchTimer = null;
    }
    if (this.pendingMicroBatch.length === 0) return;
    const chunks = this.pendingMicroBatch.splice(0);
    if (this.collabGeneration === null) return;

    const merged = chunks.length === 1 ? chunks[0]! : Y.mergeUpdates(chunks);
    const sent = this.sendDocUpdatePayload(merged, this.collabGeneration);
    if (sent) {
      this.lastDirectSendAt = performance.now();
      this.reportEditing();
    }
  }

  private broadcastLocalAwareness(): void {
    if (this.destroyed) return;
    const encoded = encodeAwarenessUpdate(this.awareness, [this.doc.clientID]);
    const alias = this.roomAlias ?? this.wsClient.getRoomAlias(this.nodeId);
    if (alias !== null && alias > 0) {
      this.wsClient.sendBinary(encodeAwarenessPutFrame(alias, this.doc.clientID, encoded));
      return;
    }
    this.wsClient.sendMessage({
      type: "collab.awareness.update",
      nodeId: this.nodeId,
      update: encodeUint8ArrayBase64(encoded),
      clientId: this.doc.clientID,
    });
  }

  private readonly handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (this.destroyed || this.isSuppressingLocalUpdates) return;
    if (
      origin === REMOTE_YJS_ORIGIN ||
      origin === SEED_YJS_ORIGIN ||
      origin === LOCAL_HYDRATE_ORIGIN
    ) {
      return;
    }
    if (
      this.readOnly ||
      this.serverReadOnly ||
      !this.readyForEdit ||
      this.collabGeneration === null
    ) {
      return;
    }

    const now = performance.now();
    // Leading-edge 0ms send when idle; coalesce bursts within a 16ms frame via Y.mergeUpdates.
    if (this.pendingMicroBatch.length === 0 && now - this.lastDirectSendAt >= UPDATE_MICRO_BATCH_MS) {
      this.lastDirectSendAt = now;
      const sent = this.sendDocUpdatePayload(update, this.collabGeneration);
      if (sent) {
        this.reportEditing();
      }
      return;
    }

    this.pendingMicroBatch.push(update);
    if (this.microBatchTimer === null) {
      this.microBatchTimer = setTimeout(() => {
        this.microBatchTimer = null;
        this.flushMicroBatch();
      }, UPDATE_MICRO_BATCH_MS);
    }
  };

  private readonly handleAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (this.destroyed || origin === REMOTE_YJS_ORIGIN) return;
    const localId = this.doc.clientID;
    const touchesLocal =
      changes.added.includes(localId) ||
      changes.updated.includes(localId) ||
      changes.removed.includes(localId);
    if (!touchesLocal) return;

    if (this.pendingAwarenessTimer !== null) return;
    this.pendingAwarenessTimer = setTimeout(() => {
      this.pendingAwarenessTimer = null;
      this.broadcastLocalAwareness();
    }, AWARENESS_THROTTLE_MS);
  };

  private readonly handleBinaryFrame = (frame: DecodedServerBinaryFrame): void => {
    if (this.destroyed) return;
    const targetNodeId = this.wsClient.resolveNodeIdByAlias(frame.roomAlias);
    if (targetNodeId !== this.nodeId) return;

    if (frame.op === COLLAB_BIN_OP.DOC_UPDATE_BCAST) {
      if (this.collabGeneration !== null && frame.collabGeneration !== this.collabGeneration) {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onGenerationReset?.();
        return;
      }
      if (this.locallyHydratedWithoutServerState) {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onSeedConflict?.();
        return;
      }
      this.collabGeneration = frame.collabGeneration;
      this.latestSeq = Math.max(this.latestSeq, frame.seq);
      this.hasServerState = true;
      this.applyRemoteDocUpdate(frame.payload, frame.collabGeneration, this.latestSeq);
      return;
    }

    if (frame.op === COLLAB_BIN_OP.DOC_ACK) {
      this.handleAckReceived(frame.collabGeneration, frame.seq);
      return;
    }

    if (frame.op === COLLAB_BIN_OP.AWARENESS_BCAST) {
      this.applyRemoteAwareness(frame.payload);
    }
  };

  private handleAckReceived(collabGeneration: number, seq: number): void {
    if (this.collabGeneration !== collabGeneration) return;
    this.latestSeq = Math.max(this.latestSeq, seq);
    if (this.awaitingSeedAck) {
      this.awaitingSeedAck = false;
      this.hasServerState = true;
      this.notifyReadyForEdit();
      return;
    }
    if (!this.hasPendingUpdates) {
      this.resolvePendingAckWaiters(true);
    }
    this.handlers?.onCommittedSeq?.({
      collabGeneration,
      seq: this.latestSeq,
    });
  }

  private readonly handleWsEvent = (event: WsServerEvent): void => {
    if (this.destroyed) return;

    if (event.type === "collab.sync.state" && event.nodeId === this.nodeId) {
      if (event.roomAlias) {
        this.roomAlias = event.roomAlias;
      }

      // Server replaced the document (e.g. MCP/restore) while we were offline: drop stale local Y.Doc and reload cleanly.
      if (
        event.resetRequired ||
        (this.collabGeneration !== null && event.collabGeneration !== this.collabGeneration)
      ) {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onGenerationReset?.();
        return;
      }

      if (event.seedConflict) {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onSeedConflict?.();
        return;
      }

      this.collabGeneration = event.collabGeneration;
      this.wsClient.setActiveCollabGeneration(this.nodeId, event.collabGeneration);
      this.latestSeq = Math.max(this.latestSeq, event.latestSeq);
      this.serverReadOnly = event.isLocked || event.role === "viewer";
      if (this.serverReadOnly) {
        this.wsClient.clearPendingCollabUpdates(this.nodeId);
      }

      if (event.needsSeed) {
        if (this.awaitingSeedAck || this.loadedFromCache) {
          this.shouldEvictOnDestroy = true;
          collabDocCache.evict(this.nodeId);
          this.onSeedConflict?.();
          return;
        }
        this.handlers?.onSeedNeeded({
          collabGeneration: event.collabGeneration,
          contentVersion: event.contentVersion,
          seedContent: event.seedContent,
          serverReadOnly: this.serverReadOnly,
        });
        this.hasSyncedOnce = true;
        this.notifyReadyForEdit();
        this.broadcastLocalAwareness();
        this.handlers?.onSynced?.({
          fromServer: false,
          needsSeed: true,
          collabGeneration: event.collabGeneration,
          latestSeq: this.latestSeq,
          projectedSeq: event.projectedSeq ?? 0,
          hadPendingOffline: false,
          isLocked: event.isLocked,
          role: event.role,
        });
        return;
      }

      if (this.locallyHydratedWithoutServerState || this.awaitingSeedAck) {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onSeedConflict?.();
        return;
      }

      if (event.update) {
        const bytes = decodeBase64ToUint8Array(event.update);
        if (bytes.byteLength > 2 || !this.loadedFromCache) {
          this.applyRemoteDocUpdate(bytes, event.collabGeneration, this.latestSeq);
        }
      }

      // Reapply and flush any unsent offline edits retained by wsClient for this generation.
      const unsentOffline = this.serverReadOnly
        ? null
        : this.wsClient.takeUnsentCollabUpdate(this.nodeId, event.collabGeneration);
      if (unsentOffline) {
        this.isSuppressingLocalUpdates = true;
        try {
          Y.applyUpdate(this.doc, unsentOffline, LOCAL_HYDRATE_ORIGIN);
        } finally {
          this.isSuppressingLocalUpdates = false;
        }
        this.sendDocUpdatePayload(unsentOffline, event.collabGeneration);
      }

      this.hasServerState = true;
      this.awaitingSeedAck = false;
      this.hasSyncedOnce = true;
      this.notifyReadyForEdit();

      // Reconcile any additional offline edits made locally against the server state vector.
      if (
        !this.readOnly &&
        !this.serverReadOnly &&
        event.stateVector &&
        !this.wsClient.hasPendingCollabUpdates(this.nodeId, event.collabGeneration)
      ) {
        try {
          const serverSv = decodeBase64ToUint8Array(event.stateVector);
          const localMissing = Y.encodeStateAsUpdate(this.doc, serverSv);
          if (localMissing.byteLength > 2) {
            this.sendDocUpdatePayload(localMissing, event.collabGeneration);
          }
        } catch {
          // Ignore malformed state vector
        }
      }

      this.broadcastLocalAwareness();
      this.handlers?.onSynced?.({
        fromServer: true,
        needsSeed: false,
        collabGeneration: event.collabGeneration,
        latestSeq: this.latestSeq,
        projectedSeq: event.projectedSeq ?? 0,
        hadPendingOffline: Boolean(unsentOffline),
        isLocked: event.isLocked,
        role: event.role,
      });
      return;
    }

    if (event.type === "collab.sync.ack" && event.nodeId === this.nodeId) {
      this.handleAckReceived(event.collabGeneration, event.seq);
      return;
    }

    if (event.type === "collab.sync.update" && event.nodeId === this.nodeId) {
      if (this.collabGeneration !== null && event.collabGeneration !== this.collabGeneration) {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onGenerationReset?.();
        return;
      }
      if (this.locallyHydratedWithoutServerState) {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onSeedConflict?.();
        return;
      }
      const bytes = decodeBase64ToUint8Array(event.update);
      this.collabGeneration = event.collabGeneration;
      this.latestSeq = Math.max(this.latestSeq, event.seq);
      this.hasServerState = true;
      this.applyRemoteDocUpdate(bytes, event.collabGeneration, this.latestSeq);
      return;
    }

    if (event.type === "collab.awareness.update" && event.nodeId === this.nodeId) {
      const bytes = decodeBase64ToUint8Array(event.update);
      this.applyRemoteAwareness(bytes);
      return;
    }

    if (event.type === "collab.awareness.remove" && event.nodeId === this.nodeId) {
      if (event.clientIds.length > 0) {
        removeAwarenessStates(this.awareness, event.clientIds, REMOTE_YJS_ORIGIN);
      }
      return;
    }

    if (event.type === "collab.error" && event.nodeId === this.nodeId) {
      this.resolvePendingAckWaiters(false);
      if (event.code === "STALE_GENERATION") {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onGenerationReset?.();
        return;
      }
      if (event.code === "NODE_LOCKED" || event.code === "READ_ONLY") {
        this.serverReadOnly = true;
        this.notifyReadyForEdit();
      }
      if (event.code === "NOT_FOUND" || event.code === "FORBIDDEN") {
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
      }
      if (this.awaitingSeedAck && event.code === "INVALID_UPDATE") {
        this.awaitingSeedAck = false;
        this.shouldEvictOnDestroy = true;
        collabDocCache.evict(this.nodeId);
        this.onCollabFallback?.(event.message);
        return;
      }
      this.onCollabError?.(event.code, event.message);
    }
  };

  private applyRemoteAwareness(bytes: Uint8Array): void {
    applyAwarenessUpdate(this.awareness, bytes, REMOTE_YJS_ORIGIN);
    const selfRemoteIds: number[] = [];
    for (const [clientId, state] of this.awareness.getStates().entries()) {
      if (clientId === this.doc.clientID) continue;
      const remoteUser = state?.user as { id?: unknown } | undefined;
      if (typeof remoteUser?.id === "string" && remoteUser.id === this.user.id) {
        selfRemoteIds.push(clientId);
      }
    }
    if (selfRemoteIds.length > 0) {
      removeAwarenessStates(this.awareness, selfRemoteIds, REMOTE_YJS_ORIGIN);
    }
  }

  private applyRemoteDocUpdate(
    bytes: Uint8Array,
    collabGeneration: number,
    seq: number,
  ): void {
    this.isApplyingRemote = true;
    try {
      Y.applyUpdate(this.doc, bytes, REMOTE_YJS_ORIGIN);
      this.handlers?.onRemoteUpdateApplied?.({ collabGeneration, seq });
    } finally {
      queueMicrotask(() => {
        this.isApplyingRemote = false;
      });
    }
  }
}

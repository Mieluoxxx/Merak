import type { SpaceMemberRole } from "@merak/shared";
import { and, asc, eq, isNull, lt, lte, sql } from "drizzle-orm";
import * as Y from "yjs";
import type { MerakDb } from "../auth/index.js";
import { canAccessSpace, isMcpTokenActive } from "../auth/middleware.js";
import { dbDialect, type PgMerakDb } from "../db/client.js";
import * as schema from "../db/schema.js";
import type { DbProvider } from "../env.js";
import type { AuthContext } from "../services/types.js";
import {
  applyStoredSnapshotToDoc,
  compactStoredSnapshot,
  encodeStoredSnapshotFromDoc,
  MAX_YJS_UPDATE_BYTES,
  mergeUpdatesV1,
  validateUpdateV1,
} from "./yjs-codec.js";
import { projectYjsDocToMarkdown, projectYjsUpdateToMarkdown } from "./yjs-markdown.js";

export type CollabErrorCode =
  | "FORBIDDEN"
  | "READ_ONLY"
  | "NODE_LOCKED"
  | "INVALID_UPDATE"
  | "NOT_FOUND"
  | "STALE_GENERATION";

export type LoadDocStateResult =
  | {
      ok: true;
      nodeId: string;
      spaceId: string;
      role: SpaceMemberRole;
      isLocked: boolean;
      collabGeneration: number;
      latestSeq: number;
      projectedSeq: number;
      update: Uint8Array | null;
      stateVector: Uint8Array | null;
      contentVersion: number;
      needsSeed: boolean;
      seedContent?: string;
      resetRequired: boolean;
    }
  | {
      ok: false;
      code: CollabErrorCode;
      message: string;
    };

export type PushDocUpdateResult =
  | {
      ok: true;
      accepted: true;
      alreadySeeded: false;
      nodeId: string;
      spaceId: string;
      role: SpaceMemberRole;
      isLocked: boolean;
      collabGeneration: number;
      seq: number;
      contentVersion: number;
      durablePending?: boolean;
      durablePromise?: Promise<number | null>;
    }
  | {
      ok: true;
      accepted: false;
      alreadySeeded: true;
      nodeId: string;
      spaceId: string;
      role: SpaceMemberRole;
      isLocked: boolean;
      collabGeneration: number;
      latestSeq: number;
      projectedSeq: number;
      contentVersion: number;
      existingState: Uint8Array;
      existingStateVector: Uint8Array;
    }
  | {
      ok: false;
      code: CollabErrorCode;
      message: string;
      currentGeneration?: number;
    };

export interface UnprojectedMarkdownResult {
  latestSeq: number;
  markdown: string;
  updatedBy: string | null;
}

export interface CollabService {
  loadDocState(
    ctx: AuthContext,
    nodeId: string,
    opts?: {
      clientStateVector?: Uint8Array;
      clientGeneration?: number;
    },
  ): Promise<LoadDocStateResult>;
  pushDocUpdate(
    ctx: AuthContext,
    nodeId: string,
    update: Uint8Array,
    opts: {
      collabGeneration: number;
      seed?: boolean;
      contentVersion?: number;
      joinedContext?: { spaceId: string; role: SpaceMemberRole };
      onDurable?: (seq: number) => void;
      onFailed?: (code: CollabErrorCode, message: string) => void;
    },
  ): Promise<PushDocUpdateResult>;
  withNodeWriteLock<T>(nodeId: string, fn: () => Promise<T>): Promise<T>;
  commitExternalDocOverride<TRow>(opts: {
    nodeId: string;
    expectedGeneration: number;
    expectedProjectedSeq: number;
    executePg: (tx: MerakDb) => Promise<TRow | undefined>;
    executeSqlite: (tx: MerakDb) => TRow | undefined;
  }): Promise<{ ok: true; row: TRow } | { ok: false; reason: "CONCURRENT_COLLAB_EDIT" | "CONFLICT" }>;
  getLatestCommittedSeq(nodeId: string, collabGeneration: number): Promise<number>;
  getUnprojectedMarkdown(
    nodeId: string,
    collabGeneration: number,
    projectedSeq: number,
  ): Promise<UnprojectedMarkdownResult | null>;
  compactNode(nodeId: string): Promise<boolean>;
  compactPendingNodes(limit?: number): Promise<number>;
  clearNodeState(nodeId: string, supersededBeforeGeneration?: number): Promise<void>;
  setOnNodeCompacted(handler: (nodeId: string) => Promise<void>): void;
  startCompactionScheduler(): void;
  stopCompactionScheduler(): void;
  onRoomMemberJoin(nodeId: string): void;
  onRoomMemberLeave(nodeId: string): void;
  setNodeLocked(nodeId: string, isLocked: boolean, contentVersion?: number): void;
  updateRoomMeta(nodeId: string, meta: { contentVersion?: number; isLocked?: boolean }): void;
  markProjectedSeq(nodeId: string, collabGeneration: number, projectedSeq: number): void;
  invalidateRoom(nodeId: string): void;
  flushNode(nodeId: string): Promise<void>;
  flushAllAndShutdown(): Promise<void>;
}

const COMPACT_IMMEDIATE_THRESHOLD = 64;
const COMPACT_BATCH_LIMIT = 200;
const COMPACT_INTERVAL_MS = 20_000;

// Write-behind cross-doc group commit parameters.
const GROUP_FLUSH_DEBOUNCE_MS = 120;
const GROUP_FLUSH_MAX_WAIT_MS = 400;
const ROOM_FLUSH_MAX_UPDATES = 64;
const ROOM_FLUSH_MAX_BYTES = 256 * 1024;

// Server-side idle Markdown projection cadence.
const PROJECTION_IDLE_MS = 2_500;
const PROJECTION_MAX_WAIT_MS = 15_000;

// Resident HotDocRoom LRU memory budget.
const MAX_HOT_ROOMS = 500;
const MAX_HOT_BYTES = 192 * 1024 * 1024;

function toUint8Array(buf: Buffer | Uint8Array): Uint8Array {
  return buf instanceof Uint8Array && !(buf instanceof Buffer)
    ? buf
    : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

interface RawSnapshotRow {
  collabGeneration: number;
  lastUpdateId: number;
  state: Buffer | Uint8Array;
  stateVector: Buffer | Uint8Array;
  updatedBy: string | null;
}

interface RawUpdateRow {
  id: number;
  updateData: Buffer | Uint8Array;
  createdBy: string | null;
}

interface HydratedDocState {
  doc: Y.Doc;
  latestSeq: number;
  lastAuthor: string | null;
  estimatedBytes: number;
  uncompactedRowCount: number;
}

function hydrateDocFromRows(
  collabGeneration: number,
  snapshotRow: RawSnapshotRow | undefined,
  updates: RawUpdateRow[],
): HydratedDocState | null {
  const snapshot =
    snapshotRow && snapshotRow.collabGeneration === collabGeneration ? snapshotRow : undefined;

  if (!snapshot && updates.length === 0) {
    return null;
  }

  const doc = new Y.Doc({ gc: true });
  let estimatedBytes = 0;

  if (snapshot) {
    const snapBytes = toUint8Array(snapshot.state);
    estimatedBytes += snapBytes.byteLength * 2;
    applyStoredSnapshotToDoc(doc, snapBytes);
  }
  for (const row of updates) {
    const u = toUint8Array(row.updateData);
    estimatedBytes += u.byteLength * 2;
    Y.applyUpdate(doc, u);
  }

  const latestUpdate = updates.length > 0 ? updates[updates.length - 1] : undefined;
  const latestSeq = Math.max(snapshot?.lastUpdateId ?? 0, latestUpdate?.id ?? 0);
  const lastAuthor = latestUpdate?.createdBy ?? snapshot?.updatedBy ?? null;

  return {
    doc,
    latestSeq,
    lastAuthor,
    estimatedBytes: Math.max(estimatedBytes, 4096),
    uncompactedRowCount: updates.length,
  };
}

interface PendingWriteEntry {
  update: Uint8Array;
  createdBy: string;
  onDurable?: (seq: number) => void;
  onFailed?: (code: CollabErrorCode, message: string) => void;
  resolveDurable: (seq: number | null) => void;
}

interface HotDocRoom {
  nodeId: string;
  spaceId: string;
  type: string;
  collabGeneration: number;
  contentVersion: number;
  isLocked: boolean;
  doc: Y.Doc;
  hasState: boolean;
  flushedSeq: number;
  projectedSeq: number;
  lastAuthor: string | null;
  pendingUpdates: PendingWriteEntry[];
  pendingBytes: number;
  uncompactedRowCount: number;
  activeMembers: number;
  estimatedBytes: number;
  projectionTimer: ReturnType<typeof setTimeout> | null;
  projectionMaxWaitTimer: ReturnType<typeof setTimeout> | null;
  flushChain: Promise<void>;
  destroyed: boolean;
}

interface NodeMetaRow {
  id: string;
  spaceId: string;
  version: number;
  collabGeneration: number;
  collabProjectedSeq: number;
  isLocked: boolean;
  type: string;
}

export function createCollabService(
  db: MerakDb,
  opts?: { dialect?: DbProvider },
): CollabService {
  const dialect = opts?.dialect ?? dbDialect;
  const rooms = new Map<string, HotDocRoom>();
  let totalEstimatedBytes = 0;

  // Tracks active WS member counts even before a HotDocRoom is hydrated.
  const memberCounts = new Map<string, number>();
  const inFlightHydrations = new Map<string, Promise<HotDocRoom | null>>();
  const compactingNodes = new Set<string>();
  const seedChains = new Map<string, Promise<void>>();

  // Global cross-doc write-behind group commit state.
  const dirtyRoomIds = new Set<string>();
  let groupFlushDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let groupFlushMaxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let groupFlushRunning = false;

  let compactionTimer: ReturnType<typeof setInterval> | null = null;
  let periodicRunning = false;
  let onNodeCompactedHandler: ((nodeId: string) => Promise<void>) | null = null;

  function touchRoom(room: HotDocRoom): void {
    if (rooms.get(room.nodeId) === room) {
      rooms.delete(room.nodeId);
      rooms.set(room.nodeId, room);
    }
  }

  function clearRoomTimers(room: HotDocRoom): void {
    if (room.projectionTimer) {
      clearTimeout(room.projectionTimer);
      room.projectionTimer = null;
    }
    if (room.projectionMaxWaitTimer) {
      clearTimeout(room.projectionMaxWaitTimer);
      room.projectionMaxWaitTimer = null;
    }
  }

  function destroyRoom(room: HotDocRoom): void {
    if (room.destroyed) return;
    room.destroyed = true;
    clearRoomTimers(room);
    dirtyRoomIds.delete(room.nodeId);
    if (rooms.get(room.nodeId) === room) {
      rooms.delete(room.nodeId);
      totalEstimatedBytes = Math.max(0, totalEstimatedBytes - room.estimatedBytes);
    }
    // Fail any orphaned pending callbacks so callers never hang indefinitely.
    if (room.pendingUpdates.length > 0) {
      const orphaned = room.pendingUpdates.splice(0);
      room.pendingBytes = 0;
      for (const entry of orphaned) {
        entry.resolveDurable(null);
      }
    }
    try {
      room.doc.destroy();
    } catch {
      // ignore destroy errors
    }
  }

  function evictIfOverBudget(): void {
    if (rooms.size <= MAX_HOT_ROOMS && totalEstimatedBytes <= MAX_HOT_BYTES) {
      return;
    }
    for (const room of rooms.values()) {
      if (rooms.size <= MAX_HOT_ROOMS && totalEstimatedBytes <= MAX_HOT_BYTES) {
        break;
      }
      // Pin rooms with active editors or unflushed updates in memory.
      if (room.activeMembers > 0 || room.pendingUpdates.length > 0 || compactingNodes.has(room.nodeId)) {
        continue;
      }
      destroyRoom(room);
    }
  }

  function installRoom(room: HotDocRoom): HotDocRoom {
    const prev = rooms.get(room.nodeId);
    if (prev && prev !== room) {
      destroyRoom(prev);
    }
    room.activeMembers = memberCounts.get(room.nodeId) ?? 0;
    rooms.set(room.nodeId, room);
    totalEstimatedBytes += room.estimatedBytes;
    evictIfOverBudget();
    return room;
  }

  function scheduleIdleProjection(room: HotDocRoom): void {
    if (!onNodeCompactedHandler || room.destroyed) return;

    if (room.projectionTimer) {
      clearTimeout(room.projectionTimer);
    }
    const nodeId = room.nodeId;
    room.projectionTimer = setTimeout(() => {
      room.projectionTimer = null;
      if (room.projectionMaxWaitTimer) {
        clearTimeout(room.projectionMaxWaitTimer);
        room.projectionMaxWaitTimer = null;
      }
      triggerRoomProjection(nodeId);
    }, PROJECTION_IDLE_MS);
    room.projectionTimer.unref?.();

    if (!room.projectionMaxWaitTimer) {
      room.projectionMaxWaitTimer = setTimeout(() => {
        room.projectionMaxWaitTimer = null;
        if (room.projectionTimer) {
          clearTimeout(room.projectionTimer);
          room.projectionTimer = null;
        }
        triggerRoomProjection(nodeId);
      }, PROJECTION_MAX_WAIT_MS);
      room.projectionMaxWaitTimer.unref?.();
    }
  }

  function triggerRoomProjection(nodeId: string): void {
    const handler = onNodeCompactedHandler;
    if (!handler) return;
    const room = rooms.get(nodeId);
    if (!room || room.destroyed || !room.hasState) return;
    if (room.pendingUpdates.length === 0 && room.flushedSeq <= room.projectedSeq) {
      return;
    }
    void handler(nodeId).catch((err) => {
      console.error(`[merak:collab] idle projection failed for ${nodeId}:`, err);
    });
  }

  function scheduleGroupFlush(immediate = false): void {
    if (immediate) {
      if (groupFlushDebounceTimer) {
        clearTimeout(groupFlushDebounceTimer);
        groupFlushDebounceTimer = null;
      }
      if (groupFlushMaxWaitTimer) {
        clearTimeout(groupFlushMaxWaitTimer);
        groupFlushMaxWaitTimer = null;
      }
      if (!groupFlushRunning) {
        queueMicrotask(() => {
          void flushDirtyRooms();
        });
      }
      return;
    }

    if (groupFlushDebounceTimer) {
      clearTimeout(groupFlushDebounceTimer);
    }
    groupFlushDebounceTimer = setTimeout(() => {
      groupFlushDebounceTimer = null;
      if (groupFlushMaxWaitTimer) {
        clearTimeout(groupFlushMaxWaitTimer);
        groupFlushMaxWaitTimer = null;
      }
      void flushDirtyRooms();
    }, GROUP_FLUSH_DEBOUNCE_MS);
    groupFlushDebounceTimer.unref?.();

    if (!groupFlushMaxWaitTimer) {
      groupFlushMaxWaitTimer = setTimeout(() => {
        groupFlushMaxWaitTimer = null;
        if (groupFlushDebounceTimer) {
          clearTimeout(groupFlushDebounceTimer);
          groupFlushDebounceTimer = null;
        }
        void flushDirtyRooms();
      }, GROUP_FLUSH_MAX_WAIT_MS);
      groupFlushMaxWaitTimer.unref?.();
    }
  }

  interface DrainedRoomBatch {
    room: HotDocRoom;
    entries: PendingWriteEntry[];
    mergedUpdate: Uint8Array;
    lastAuthor: string;
    expectedGeneration: number;
  }

  function drainRoomBatch(room: HotDocRoom): DrainedRoomBatch | null {
    if (room.destroyed || room.pendingUpdates.length === 0) {
      return null;
    }
    const entries = room.pendingUpdates.splice(0);
    room.pendingBytes = 0;
    const mergedUpdate =
      entries.length === 1
        ? entries[0]!.update
        : mergeUpdatesV1(entries.map((entry) => entry.update));
    const lastAuthor = entries[entries.length - 1]!.createdBy;
    return {
      room,
      entries,
      mergedUpdate,
      lastAuthor,
      expectedGeneration: room.collabGeneration,
    };
  }

  interface CommitBatchOutcome {
    batch: DrainedRoomBatch;
    ok: boolean;
    seq?: number;
    errorCode?: CollabErrorCode;
    errorMessage?: string;
    evictRoom?: boolean;
    lockRoom?: boolean;
  }

  function finalizeBatchOutcomes(outcomes: CommitBatchOutcome[]): void {
    const compactCandidates: string[] = [];

    for (const outcome of outcomes) {
      const { batch } = outcome;
      const { room, entries } = batch;

      if (outcome.ok && outcome.seq !== undefined) {
        if (!room.destroyed && room.collabGeneration === batch.expectedGeneration) {
          room.flushedSeq = Math.max(room.flushedSeq, outcome.seq);
          room.uncompactedRowCount += 1;
          if (room.uncompactedRowCount >= COMPACT_IMMEDIATE_THRESHOLD) {
            compactCandidates.push(room.nodeId);
          }
        }
        for (const entry of entries) {
          entry.resolveDurable(outcome.seq);
          try {
            entry.onDurable?.(outcome.seq);
          } catch (err) {
            console.error(`[merak:collab] onDurable callback failed for ${room.nodeId}:`, err);
          }
        }
      } else {
        const code = outcome.errorCode ?? "STALE_GENERATION";
        const message = outcome.errorMessage ?? "Document update rejected";
        if (outcome.lockRoom && !room.destroyed) {
          room.isLocked = true;
        }
        if (outcome.evictRoom) {
          destroyRoom(room);
        }
        for (const entry of entries) {
          entry.resolveDurable(null);
          try {
            entry.onFailed?.(code, message);
          } catch (err) {
            console.error(`[merak:collab] onFailed callback failed for ${room.nodeId}:`, err);
          }
        }
      }
    }

    for (const nodeId of compactCandidates) {
      setImmediate(() => {
        void compactNode(nodeId);
      });
    }
  }

  async function commitBatchesToDb(batches: DrainedRoomBatch[]): Promise<void> {
    if (batches.length === 0) return;
    const now = new Date().toISOString();

    if (dialect === "sqlite") {
      try {
        const outcomes = db.transaction((tx): CommitBatchOutcome[] => {
          const results: CommitBatchOutcome[] = [];
          for (const batch of batches) {
            const fresh = tx
              .select({
                collabGeneration: schema.nodes.collabGeneration,
                isLocked: schema.nodes.isLocked,
                type: schema.nodes.type,
              })
              .from(schema.nodes)
              .where(and(eq(schema.nodes.id, batch.room.nodeId), isNull(schema.nodes.deletedAt)))
              .limit(1)
              .get();

            if (!fresh) {
              results.push({
                batch,
                ok: false,
                errorCode: "NOT_FOUND",
                errorMessage: "Document not found",
                evictRoom: true,
              });
              continue;
            }
            if (fresh.type !== "doc") {
              results.push({
                batch,
                ok: false,
                errorCode: "INVALID_UPDATE",
                errorMessage: "CRDT updates are only supported for Markdown documents",
                evictRoom: true,
              });
              continue;
            }
            if (fresh.isLocked) {
              results.push({
                batch,
                ok: false,
                errorCode: "NODE_LOCKED",
                errorMessage: "This document is locked",
                lockRoom: true,
              });
              continue;
            }
            if (fresh.collabGeneration !== batch.expectedGeneration) {
              results.push({
                batch,
                ok: false,
                errorCode: "STALE_GENERATION",
                errorMessage: "Document was updated externally; resync required",
                evictRoom: true,
              });
              continue;
            }

            const inserted = tx
              .insert(schema.nodeYjsUpdates)
              .values({
                nodeId: batch.room.nodeId,
                collabGeneration: batch.expectedGeneration,
                updateData: Buffer.from(batch.mergedUpdate),
                createdBy: batch.lastAuthor,
                createdAt: now,
              })
              .returning({ id: schema.nodeYjsUpdates.id })
              .get();

            results.push({ batch, ok: true, seq: inserted.id });
          }
          return results;
        });

        finalizeBatchOutcomes(outcomes);
      } catch (err) {
        console.error("[merak:collab] SQLite group commit failed:", err);
        finalizeBatchOutcomes(
          batches.map((batch) => ({
            batch,
            ok: false,
            errorCode: "INVALID_UPDATE" as const,
            errorMessage: "Failed to persist collaborative edits",
          })),
        );
      }
      return;
    }

    // PostgreSQL: use FOR SHARE so concurrent collab flushes never block each other while
    // external overrides (FOR UPDATE) remain strictly serialized against live edits.
    const outcomes = await Promise.all(
      batches.map(async (batch): Promise<CommitBatchOutcome> => {
        try {
          return await (db as unknown as PgMerakDb).transaction(async (pgTx) => {
            const tx = pgTx as unknown as MerakDb;
            await pgTx.execute(sql`SELECT 1 FROM nodes WHERE id = ${batch.room.nodeId} FOR SHARE`);

            const currentRows = await tx
              .select({
                collabGeneration: schema.nodes.collabGeneration,
                isLocked: schema.nodes.isLocked,
                type: schema.nodes.type,
              })
              .from(schema.nodes)
              .where(and(eq(schema.nodes.id, batch.room.nodeId), isNull(schema.nodes.deletedAt)))
              .limit(1);

            const fresh = currentRows[0];
            if (!fresh) {
              return {
                batch,
                ok: false,
                errorCode: "NOT_FOUND",
                errorMessage: "Document not found",
                evictRoom: true,
              };
            }
            if (fresh.type !== "doc") {
              return {
                batch,
                ok: false,
                errorCode: "INVALID_UPDATE",
                errorMessage: "CRDT updates are only supported for Markdown documents",
                evictRoom: true,
              };
            }
            if (fresh.isLocked) {
              return {
                batch,
                ok: false,
                errorCode: "NODE_LOCKED",
                errorMessage: "This document is locked",
                lockRoom: true,
              };
            }
            if (fresh.collabGeneration !== batch.expectedGeneration) {
              return {
                batch,
                ok: false,
                errorCode: "STALE_GENERATION",
                errorMessage: "Document was updated externally; resync required",
                evictRoom: true,
              };
            }

            const inserted = await tx
              .insert(schema.nodeYjsUpdates)
              .values({
                nodeId: batch.room.nodeId,
                collabGeneration: batch.expectedGeneration,
                updateData: Buffer.from(batch.mergedUpdate),
                createdBy: batch.lastAuthor,
                createdAt: now,
              })
              .returning({ id: schema.nodeYjsUpdates.id });

            return { batch, ok: true, seq: inserted[0]!.id };
          });
        } catch (err) {
          console.error(`[merak:collab] PG flush failed for ${batch.room.nodeId}:`, err);
          return {
            batch,
            ok: false,
            errorCode: "INVALID_UPDATE",
            errorMessage: "Failed to persist collaborative edits",
          };
        }
      }),
    );

    finalizeBatchOutcomes(outcomes);
  }

  async function flushDirtyRooms(): Promise<void> {
    if (groupFlushRunning) return;
    groupFlushRunning = true;
    try {
      while (dirtyRoomIds.size > 0) {
        const ids = Array.from(dirtyRoomIds);
        dirtyRoomIds.clear();

        const batches: DrainedRoomBatch[] = [];
        for (const id of ids) {
          const room = rooms.get(id);
          if (!room) continue;
          const batch = drainRoomBatch(room);
          if (batch) {
            batches.push(batch);
          }
        }

        if (batches.length === 0) continue;

        let releaseBatch!: () => void;
        const batchDone = new Promise<void>((resolve) => {
          releaseBatch = resolve;
        });

        const prevChains: Promise<void>[] = [];
        for (const batch of batches) {
          prevChains.push(batch.room.flushChain);
          batch.room.flushChain = batch.room.flushChain.then(() => batchDone);
        }

        if (prevChains.length > 0) {
          await Promise.all(prevChains);
        }

        try {
          await commitBatchesToDb(batches);
        } finally {
          releaseBatch();
        }
      }
    } finally {
      groupFlushRunning = false;
      if (dirtyRoomIds.size > 0) {
        scheduleGroupFlush(false);
      }
    }
  }

  async function flushRoomNow(nodeId: string): Promise<void> {
    const room = rooms.get(nodeId);
    if (!room) return;

    // Wait for any in-flight flush on this room first, then drain and flush any newly queued edits.
    await room.flushChain;

    while (!room.destroyed && room.pendingUpdates.length > 0) {
      dirtyRoomIds.delete(nodeId);
      const batch = drainRoomBatch(room);
      if (!batch) break;

      let release!: () => void;
      const done = new Promise<void>((resolve) => {
        release = resolve;
      });
      const prev = room.flushChain;
      room.flushChain = prev.then(() => done);
      await prev;
      try {
        await commitBatchesToDb([batch]);
      } finally {
        release();
      }
    }
  }

  async function withNodeWriteLock<T>(nodeId: string, fn: () => Promise<T>): Promise<T> {
    const prev = seedChains.get(nodeId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    seedChains.set(nodeId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (seedChains.get(nodeId) === tail) {
        seedChains.delete(nodeId);
      }
    }
  }

  async function resolveNodeAccess(
    ctx: AuthContext,
    nodeId: string,
  ): Promise<
    | { ok: true; node: NodeMetaRow; role: SpaceMemberRole }
    | { ok: false; code: CollabErrorCode; message: string }
  > {
    if (!(await isMcpTokenActive(db, ctx))) {
      return { ok: false, code: "FORBIDDEN", message: "MCP token revoked or expired" };
    }

    const rows = await db
      .select({
        id: schema.nodes.id,
        spaceId: schema.nodes.spaceId,
        version: schema.nodes.version,
        collabGeneration: schema.nodes.collabGeneration,
        collabProjectedSeq: schema.nodes.collabProjectedSeq,
        isLocked: schema.nodes.isLocked,
        type: schema.nodes.type,
        role: schema.spaceMembers.role,
      })
      .from(schema.nodes)
      .innerJoin(
        schema.spaceMembers,
        and(
          eq(schema.spaceMembers.spaceId, schema.nodes.spaceId),
          eq(schema.spaceMembers.userId, ctx.userId),
        ),
      )
      .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return { ok: false, code: "NOT_FOUND", message: "Document not found" };
    }
    if (!canAccessSpace(ctx, row.spaceId)) {
      return { ok: false, code: "FORBIDDEN", message: "Forbidden space" };
    }

    return {
      ok: true,
      node: {
        id: row.id,
        spaceId: row.spaceId,
        version: row.version,
        collabGeneration: row.collabGeneration,
        collabProjectedSeq: row.collabProjectedSeq,
        isLocked: row.isLocked,
        type: row.type,
      },
      role: row.role,
    };
  }

  /**
   * Single-flight cold DB hydration into a resident HotDocRoom.
   * Only fetches nodes.content when no CRDT snapshot/updates exist yet (needsSeed).
   */
  async function hydrateRoomFromDb(nodeId: string): Promise<{
    room: HotDocRoom | null;
    node: NodeMetaRow | null;
    seedContent?: string;
  }> {
    const loadFromDb = async (): Promise<{
      room: HotDocRoom | null;
      node: NodeMetaRow | null;
      seedContent?: string;
    }> => {
      if (dialect === "postgres") {
        return (db as unknown as PgMerakDb).transaction(
          async (pgTx) => {
            const tx = pgTx as unknown as MerakDb;
            const nodeRows = await tx
              .select({
                id: schema.nodes.id,
                spaceId: schema.nodes.spaceId,
                version: schema.nodes.version,
                collabGeneration: schema.nodes.collabGeneration,
                collabProjectedSeq: schema.nodes.collabProjectedSeq,
                isLocked: schema.nodes.isLocked,
                type: schema.nodes.type,
              })
              .from(schema.nodes)
              .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
              .limit(1);

            const node = nodeRows[0];
            if (!node) return { room: null, node: null };

            const [snapshots, updates] = await Promise.all([
              tx
                .select({
                  collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                  lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
                  state: schema.nodeYjsSnapshots.state,
                  stateVector: schema.nodeYjsSnapshots.stateVector,
                  updatedBy: schema.nodeYjsSnapshots.updatedBy,
                })
                .from(schema.nodeYjsSnapshots)
                .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
                .limit(1),
              tx
                .select({
                  id: schema.nodeYjsUpdates.id,
                  updateData: schema.nodeYjsUpdates.updateData,
                  createdBy: schema.nodeYjsUpdates.createdBy,
                })
                .from(schema.nodeYjsUpdates)
                .where(
                  and(
                    eq(schema.nodeYjsUpdates.nodeId, nodeId),
                    eq(schema.nodeYjsUpdates.collabGeneration, node.collabGeneration),
                  ),
                )
                .orderBy(asc(schema.nodeYjsUpdates.id)),
            ]);

            const hydrated = hydrateDocFromRows(node.collabGeneration, snapshots[0], updates);
            if (!hydrated) {
              const contentRows = await tx
                .select({ content: schema.nodes.content })
                .from(schema.nodes)
                .where(eq(schema.nodes.id, nodeId))
                .limit(1);
              return { room: null, node, seedContent: contentRows[0]?.content ?? "" };
            }

            const existing = rooms.get(nodeId);
            if (
              existing &&
              !existing.destroyed &&
              existing.hasState &&
              existing.collabGeneration === node.collabGeneration
            ) {
              hydrated.doc.destroy();
              existing.isLocked = node.isLocked;
              existing.contentVersion = node.version;
              existing.projectedSeq = Math.max(existing.projectedSeq, node.collabProjectedSeq);
              touchRoom(existing);
              return { room: existing, node };
            }

            const room = installRoom({
              nodeId: node.id,
              spaceId: node.spaceId,
              type: node.type,
              collabGeneration: node.collabGeneration,
              contentVersion: node.version,
              isLocked: node.isLocked,
              doc: hydrated.doc,
              hasState: true,
              flushedSeq: hydrated.latestSeq,
              projectedSeq: node.collabProjectedSeq,
              lastAuthor: hydrated.lastAuthor,
              pendingUpdates: [],
              pendingBytes: 0,
              uncompactedRowCount: hydrated.uncompactedRowCount,
              activeMembers: memberCounts.get(node.id) ?? 0,
              estimatedBytes: hydrated.estimatedBytes,
              projectionTimer: null,
              projectionMaxWaitTimer: null,
              flushChain: Promise.resolve(),
              destroyed: false,
            });
            return { room, node };
          },
          { isolationLevel: "repeatable read", accessMode: "read only" },
        );
      }

      return db.transaction((tx) => {
        const node = tx
          .select({
            id: schema.nodes.id,
            spaceId: schema.nodes.spaceId,
            version: schema.nodes.version,
            collabGeneration: schema.nodes.collabGeneration,
            collabProjectedSeq: schema.nodes.collabProjectedSeq,
            isLocked: schema.nodes.isLocked,
            type: schema.nodes.type,
          })
          .from(schema.nodes)
          .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
          .limit(1)
          .get();

        if (!node) return { room: null, node: null };

        const snapshot = tx
          .select({
            collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
            lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
            state: schema.nodeYjsSnapshots.state,
            stateVector: schema.nodeYjsSnapshots.stateVector,
            updatedBy: schema.nodeYjsSnapshots.updatedBy,
          })
          .from(schema.nodeYjsSnapshots)
          .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
          .limit(1)
          .get();

        const updates = tx
          .select({
            id: schema.nodeYjsUpdates.id,
            updateData: schema.nodeYjsUpdates.updateData,
            createdBy: schema.nodeYjsUpdates.createdBy,
          })
          .from(schema.nodeYjsUpdates)
          .where(
            and(
              eq(schema.nodeYjsUpdates.nodeId, nodeId),
              eq(schema.nodeYjsUpdates.collabGeneration, node.collabGeneration),
            ),
          )
          .orderBy(asc(schema.nodeYjsUpdates.id))
          .all();

        const hydrated = hydrateDocFromRows(node.collabGeneration, snapshot, updates);
        if (!hydrated) {
          const contentRow = tx
            .select({ content: schema.nodes.content })
            .from(schema.nodes)
            .where(eq(schema.nodes.id, nodeId))
            .limit(1)
            .get();
          return { room: null, node, seedContent: contentRow?.content ?? "" };
        }

        const existing = rooms.get(nodeId);
        if (
          existing &&
          !existing.destroyed &&
          existing.hasState &&
          existing.collabGeneration === node.collabGeneration
        ) {
          hydrated.doc.destroy();
          existing.isLocked = node.isLocked;
          existing.contentVersion = node.version;
          existing.projectedSeq = Math.max(existing.projectedSeq, node.collabProjectedSeq);
          touchRoom(existing);
          return { room: existing, node };
        }

        const room = installRoom({
          nodeId: node.id,
          spaceId: node.spaceId,
          type: node.type,
          collabGeneration: node.collabGeneration,
          contentVersion: node.version,
          isLocked: node.isLocked,
          doc: hydrated.doc,
          hasState: true,
          flushedSeq: hydrated.latestSeq,
          projectedSeq: node.collabProjectedSeq,
          lastAuthor: hydrated.lastAuthor,
          pendingUpdates: [],
          pendingBytes: 0,
          uncompactedRowCount: hydrated.uncompactedRowCount,
          activeMembers: memberCounts.get(node.id) ?? 0,
          estimatedBytes: hydrated.estimatedBytes,
          projectionTimer: null,
          projectionMaxWaitTimer: null,
          flushChain: Promise.resolve(),
          destroyed: false,
        });
        return { room, node };
      });
    };

    const existingFlight = inFlightHydrations.get(nodeId);
    if (existingFlight) {
      const room = await existingFlight;
      if (room && !room.destroyed) {
        return {
          room,
          node: {
            id: room.nodeId,
            spaceId: room.spaceId,
            version: room.contentVersion,
            collabGeneration: room.collabGeneration,
            collabProjectedSeq: room.projectedSeq,
            isLocked: room.isLocked,
            type: room.type,
          },
        };
      }
    }

    let resultCapture!: {
      room: HotDocRoom | null;
      node: NodeMetaRow | null;
      seedContent?: string;
    };
    const promise = loadFromDb().then((res) => {
      resultCapture = res;
      return res.room;
    });
    inFlightHydrations.set(nodeId, promise);
    try {
      await promise;
      return resultCapture;
    } finally {
      if (inFlightHydrations.get(nodeId) === promise) {
        inFlightHydrations.delete(nodeId);
      }
    }
  }

  async function readColdMergedDoc(
    nodeId: string,
    collabGeneration: number,
  ): Promise<HydratedDocState | null> {
    if (dialect === "postgres") {
      return (db as unknown as PgMerakDb).transaction(
        async (pgTx) => {
          const tx = pgTx as unknown as MerakDb;
          const [snapshots, updates] = await Promise.all([
            tx
              .select({
                collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
                state: schema.nodeYjsSnapshots.state,
                stateVector: schema.nodeYjsSnapshots.stateVector,
                updatedBy: schema.nodeYjsSnapshots.updatedBy,
              })
              .from(schema.nodeYjsSnapshots)
              .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
              .limit(1),
            tx
              .select({
                id: schema.nodeYjsUpdates.id,
                updateData: schema.nodeYjsUpdates.updateData,
                createdBy: schema.nodeYjsUpdates.createdBy,
              })
              .from(schema.nodeYjsUpdates)
              .where(
                and(
                  eq(schema.nodeYjsUpdates.nodeId, nodeId),
                  eq(schema.nodeYjsUpdates.collabGeneration, collabGeneration),
                ),
              )
              .orderBy(asc(schema.nodeYjsUpdates.id)),
          ]);
          return hydrateDocFromRows(collabGeneration, snapshots[0], updates);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    }

    return db.transaction((tx) => {
      const snapshot = tx
        .select({
          collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
          lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
          state: schema.nodeYjsSnapshots.state,
          stateVector: schema.nodeYjsSnapshots.stateVector,
          updatedBy: schema.nodeYjsSnapshots.updatedBy,
        })
        .from(schema.nodeYjsSnapshots)
        .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
        .limit(1)
        .get();

      const updates = tx
        .select({
          id: schema.nodeYjsUpdates.id,
          updateData: schema.nodeYjsUpdates.updateData,
          createdBy: schema.nodeYjsUpdates.createdBy,
        })
        .from(schema.nodeYjsUpdates)
        .where(
          and(
            eq(schema.nodeYjsUpdates.nodeId, nodeId),
            eq(schema.nodeYjsUpdates.collabGeneration, collabGeneration),
          ),
        )
        .orderBy(asc(schema.nodeYjsUpdates.id))
        .all();

      return hydrateDocFromRows(collabGeneration, snapshot, updates);
    });
  }

  /**
   * Zero-lock-hold compaction: encodes MKZ2 (Yjs V2 + zstd) snapshot OUTSIDE any DB write lock,
   * then performs a short UPSERT + range DELETE (id <= targetSeq).
   */
  async function compactNode(nodeId: string): Promise<boolean> {
    if (compactingNodes.has(nodeId)) return false;
    compactingNodes.add(nodeId);
    try {
      const hotRoom = rooms.get(nodeId);
      if (hotRoom && !hotRoom.destroyed && hotRoom.hasState) {
        await flushRoomNow(nodeId);
        if (hotRoom.destroyed || hotRoom.flushedSeq === 0) {
          return false;
        }

        const targetGen = hotRoom.collabGeneration;
        const targetSeq = hotRoom.flushedSeq;
        const baseVersion = hotRoom.contentVersion;
        const lastAuthor = hotRoom.lastAuthor ?? "system";

        // Encode compressed MKZ2 snapshot outside DB transaction so no DB lock is held during compression.
        const { stored: state, stateVector } = encodeStoredSnapshotFromDoc(hotRoom.doc);
        const now = new Date().toISOString();
        let compacted = false;

        if (dialect === "postgres") {
          await (db as unknown as PgMerakDb).transaction(async (pgTx) => {
            const tx = pgTx as unknown as MerakDb;
            await pgTx.execute(sql`SELECT 1 FROM nodes WHERE id = ${nodeId} FOR SHARE`);
            const nodeRows = await tx
              .select({ collabGeneration: schema.nodes.collabGeneration })
              .from(schema.nodes)
              .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
              .limit(1);
            if (!nodeRows[0] || nodeRows[0].collabGeneration !== targetGen) {
              return;
            }

            await tx
              .delete(schema.nodeYjsUpdates)
              .where(
                and(
                  eq(schema.nodeYjsUpdates.nodeId, nodeId),
                  lt(schema.nodeYjsUpdates.collabGeneration, targetGen),
                ),
              );

            const existingSnap = await tx
              .select({
                collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
              })
              .from(schema.nodeYjsSnapshots)
              .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
              .limit(1);

            if (
              existingSnap[0] &&
              existingSnap[0].collabGeneration === targetGen &&
              existingSnap[0].lastUpdateId >= targetSeq
            ) {
              return;
            }

            await tx
              .insert(schema.nodeYjsSnapshots)
              .values({
                nodeId,
                collabGeneration: targetGen,
                lastUpdateId: targetSeq,
                state: Buffer.from(state),
                stateVector: Buffer.from(stateVector),
                baseVersion,
                updatedBy: lastAuthor,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: schema.nodeYjsSnapshots.nodeId,
                set: {
                  collabGeneration: targetGen,
                  lastUpdateId: targetSeq,
                  state: Buffer.from(state),
                  stateVector: Buffer.from(stateVector),
                  baseVersion,
                  updatedBy: lastAuthor,
                  updatedAt: now,
                },
              });

            await tx
              .delete(schema.nodeYjsUpdates)
              .where(
                and(
                  eq(schema.nodeYjsUpdates.nodeId, nodeId),
                  eq(schema.nodeYjsUpdates.collabGeneration, targetGen),
                  lte(schema.nodeYjsUpdates.id, targetSeq),
                ),
              );
            compacted = true;
          });
        } else {
          db.transaction((tx) => {
            const nodeRow = tx
              .select({ collabGeneration: schema.nodes.collabGeneration })
              .from(schema.nodes)
              .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
              .limit(1)
              .get();
            if (!nodeRow || nodeRow.collabGeneration !== targetGen) {
              return;
            }

            tx.delete(schema.nodeYjsUpdates)
              .where(
                and(
                  eq(schema.nodeYjsUpdates.nodeId, nodeId),
                  lt(schema.nodeYjsUpdates.collabGeneration, targetGen),
                ),
              )
              .run();

            const existingSnap = tx
              .select({
                collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
              })
              .from(schema.nodeYjsSnapshots)
              .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
              .limit(1)
              .get();

            if (
              existingSnap &&
              existingSnap.collabGeneration === targetGen &&
              existingSnap.lastUpdateId >= targetSeq
            ) {
              return;
            }

            tx.insert(schema.nodeYjsSnapshots)
              .values({
                nodeId,
                collabGeneration: targetGen,
                lastUpdateId: targetSeq,
                state: Buffer.from(state),
                stateVector: Buffer.from(stateVector),
                baseVersion,
                updatedBy: lastAuthor,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: schema.nodeYjsSnapshots.nodeId,
                set: {
                  collabGeneration: targetGen,
                  lastUpdateId: targetSeq,
                  state: Buffer.from(state),
                  stateVector: Buffer.from(stateVector),
                  baseVersion,
                  updatedBy: lastAuthor,
                  updatedAt: now,
                },
              })
              .run();

            tx.delete(schema.nodeYjsUpdates)
              .where(
                and(
                  eq(schema.nodeYjsUpdates.nodeId, nodeId),
                  eq(schema.nodeYjsUpdates.collabGeneration, targetGen),
                  lte(schema.nodeYjsUpdates.id, targetSeq),
                ),
              )
              .run();
            compacted = true;
          });
        }

        if (compacted) {
          hotRoom.uncompactedRowCount = 0;
          if (onNodeCompactedHandler && hotRoom.flushedSeq > hotRoom.projectedSeq) {
            void onNodeCompactedHandler(nodeId).catch((err) => {
              console.error(`[merak:collab] post-compaction projection failed for ${nodeId}:`, err);
            });
          }
          return true;
        }
        return false;
      }

      // Cold compaction path (node not resident in RAM): read snapshot + batch outside write lock,
      // compact via O(N) Y.Doc + MKZ2 V2+zstd outside lock, then short transactional swap.
      const coldBatch =
        dialect === "postgres"
          ? await (db as unknown as PgMerakDb).transaction(
              async (pgTx) => {
                const tx = pgTx as unknown as MerakDb;
                const nodeRows = await tx
                  .select({
                    version: schema.nodes.version,
                    collabGeneration: schema.nodes.collabGeneration,
                  })
                  .from(schema.nodes)
                  .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
                  .limit(1);
                const nodeRow = nodeRows[0];
                if (!nodeRow) return null;

                const [snaps, pending] = await Promise.all([
                  tx
                    .select({
                      collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                      lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
                      state: schema.nodeYjsSnapshots.state,
                    })
                    .from(schema.nodeYjsSnapshots)
                    .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
                    .limit(1),
                  tx
                    .select({
                      id: schema.nodeYjsUpdates.id,
                      updateData: schema.nodeYjsUpdates.updateData,
                      createdBy: schema.nodeYjsUpdates.createdBy,
                    })
                    .from(schema.nodeYjsUpdates)
                    .where(
                      and(
                        eq(schema.nodeYjsUpdates.nodeId, nodeId),
                        eq(schema.nodeYjsUpdates.collabGeneration, nodeRow.collabGeneration),
                      ),
                    )
                    .orderBy(asc(schema.nodeYjsUpdates.id))
                    .limit(COMPACT_BATCH_LIMIT),
                ]);
                return { nodeRow, snap: snaps[0], pending };
              },
              { isolationLevel: "repeatable read", accessMode: "read only" },
            )
          : db.transaction((tx) => {
              const nodeRow = tx
                .select({
                  version: schema.nodes.version,
                  collabGeneration: schema.nodes.collabGeneration,
                })
                .from(schema.nodes)
                .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
                .limit(1)
                .get();
              if (!nodeRow) return null;

              const snap = tx
                .select({
                  collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                  lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
                  state: schema.nodeYjsSnapshots.state,
                })
                .from(schema.nodeYjsSnapshots)
                .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
                .limit(1)
                .get();

              const pending = tx
                .select({
                  id: schema.nodeYjsUpdates.id,
                  updateData: schema.nodeYjsUpdates.updateData,
                  createdBy: schema.nodeYjsUpdates.createdBy,
                })
                .from(schema.nodeYjsUpdates)
                .where(
                  and(
                    eq(schema.nodeYjsUpdates.nodeId, nodeId),
                    eq(schema.nodeYjsUpdates.collabGeneration, nodeRow.collabGeneration),
                  ),
                )
                .orderBy(asc(schema.nodeYjsUpdates.id))
                .limit(COMPACT_BATCH_LIMIT)
                .all();

              return { nodeRow, snap, pending };
            });

      if (!coldBatch || coldBatch.pending.length === 0) {
        return false;
      }

      const { nodeRow, snap, pending } = coldBatch;
      const matchingSnap =
        snap && snap.collabGeneration === nodeRow.collabGeneration ? snap : undefined;
      const parts: Uint8Array[] = [];
      if (matchingSnap) {
        parts.push(toUint8Array(matchingSnap.state));
      }
      for (const row of pending) {
        parts.push(toUint8Array(row.updateData));
      }

      const maxUpdateId = pending[pending.length - 1]!.id;
      const lastAuthor = pending[pending.length - 1]!.createdBy ?? "system";
      const nextLastUpdateId = Math.max(matchingSnap?.lastUpdateId ?? 0, maxUpdateId);
      const { stored: state, stateVector } = compactStoredSnapshot(parts);
      const now = new Date().toISOString();
      let compacted = false;

      if (dialect === "postgres") {
        await (db as unknown as PgMerakDb).transaction(async (pgTx) => {
          const tx = pgTx as unknown as MerakDb;
          await pgTx.execute(sql`SELECT 1 FROM nodes WHERE id = ${nodeId} FOR UPDATE`);
          const freshRows = await tx
            .select({ collabGeneration: schema.nodes.collabGeneration })
            .from(schema.nodes)
            .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
            .limit(1);
          if (!freshRows[0] || freshRows[0].collabGeneration !== nodeRow.collabGeneration) {
            return;
          }

          const currentSnap = await tx
            .select({
              collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
              lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
            })
            .from(schema.nodeYjsSnapshots)
            .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
            .limit(1);
          if (
            currentSnap[0] &&
            currentSnap[0].collabGeneration === nodeRow.collabGeneration &&
            currentSnap[0].lastUpdateId !== (matchingSnap?.lastUpdateId ?? 0)
          ) {
            return;
          }

          await tx
            .insert(schema.nodeYjsSnapshots)
            .values({
              nodeId,
              collabGeneration: nodeRow.collabGeneration,
              lastUpdateId: nextLastUpdateId,
              state: Buffer.from(state),
              stateVector: Buffer.from(stateVector),
              baseVersion: nodeRow.version,
              updatedBy: lastAuthor,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: schema.nodeYjsSnapshots.nodeId,
              set: {
                collabGeneration: nodeRow.collabGeneration,
                lastUpdateId: nextLastUpdateId,
                state: Buffer.from(state),
                stateVector: Buffer.from(stateVector),
                baseVersion: nodeRow.version,
                updatedBy: lastAuthor,
                updatedAt: now,
              },
            });

          await tx
            .delete(schema.nodeYjsUpdates)
            .where(
              and(
                eq(schema.nodeYjsUpdates.nodeId, nodeId),
                eq(schema.nodeYjsUpdates.collabGeneration, nodeRow.collabGeneration),
                lte(schema.nodeYjsUpdates.id, maxUpdateId),
              ),
            );
          compacted = true;
        });
      } else {
        db.transaction((tx) => {
          const freshRow = tx
            .select({ collabGeneration: schema.nodes.collabGeneration })
            .from(schema.nodes)
            .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
            .limit(1)
            .get();
          if (!freshRow || freshRow.collabGeneration !== nodeRow.collabGeneration) {
            return;
          }

          const currentSnap = tx
            .select({
              collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
              lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
            })
            .from(schema.nodeYjsSnapshots)
            .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
            .limit(1)
            .get();
          if (
            currentSnap &&
            currentSnap.collabGeneration === nodeRow.collabGeneration &&
            currentSnap.lastUpdateId !== (matchingSnap?.lastUpdateId ?? 0)
          ) {
            return;
          }

          tx.insert(schema.nodeYjsSnapshots)
            .values({
              nodeId,
              collabGeneration: nodeRow.collabGeneration,
              lastUpdateId: nextLastUpdateId,
              state: Buffer.from(state),
              stateVector: Buffer.from(stateVector),
              baseVersion: nodeRow.version,
              updatedBy: lastAuthor,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: schema.nodeYjsSnapshots.nodeId,
              set: {
                collabGeneration: nodeRow.collabGeneration,
                lastUpdateId: nextLastUpdateId,
                state: Buffer.from(state),
                stateVector: Buffer.from(stateVector),
                baseVersion: nodeRow.version,
                updatedBy: lastAuthor,
                updatedAt: now,
              },
            })
            .run();

          tx.delete(schema.nodeYjsUpdates)
            .where(
              and(
                eq(schema.nodeYjsUpdates.nodeId, nodeId),
                eq(schema.nodeYjsUpdates.collabGeneration, nodeRow.collabGeneration),
                lte(schema.nodeYjsUpdates.id, maxUpdateId),
              ),
            )
            .run();
          compacted = true;
        });
      }

      if (compacted && onNodeCompactedHandler) {
        void onNodeCompactedHandler(nodeId).catch((err) => {
          console.error(`[merak:collab] post-compaction projection failed for ${nodeId}:`, err);
        });
      }
      return compacted;
    } catch (err) {
      console.error(`[merak:collab] compaction failed for node ${nodeId}:`, err);
      return false;
    } finally {
      compactingNodes.delete(nodeId);
    }
  }

  async function compactPendingNodes(limit = 50): Promise<number> {
    const rows = await db
      .select({ nodeId: schema.nodeYjsUpdates.nodeId })
      .from(schema.nodeYjsUpdates)
      .groupBy(schema.nodeYjsUpdates.nodeId)
      .orderBy(sql`MIN(${schema.nodeYjsUpdates.id}) ASC`)
      .limit(limit);

    let compacted = 0;
    for (const row of rows) {
      if (await compactNode(row.nodeId)) {
        compacted += 1;
      }
    }
    return compacted;
  }

  async function getLatestCommittedSeq(
    nodeId: string,
    collabGeneration: number,
  ): Promise<number> {
    const hotRoom = rooms.get(nodeId);
    if (hotRoom && !hotRoom.destroyed && hotRoom.collabGeneration === collabGeneration) {
      if (hotRoom.pendingUpdates.length > 0) {
        await flushRoomNow(nodeId);
      }
      if (!hotRoom.destroyed && hotRoom.collabGeneration === collabGeneration) {
        return hotRoom.flushedSeq;
      }
    }

    if (dialect === "postgres") {
      return (db as unknown as PgMerakDb).transaction(
        async (pgTx) => {
          const tx = pgTx as unknown as MerakDb;
          const [snapRows, updateMaxRows] = await Promise.all([
            tx
              .select({
                collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
              })
              .from(schema.nodeYjsSnapshots)
              .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
              .limit(1),
            tx
              .select({ maxId: sql<number | null>`MAX(${schema.nodeYjsUpdates.id})` })
              .from(schema.nodeYjsUpdates)
              .where(
                and(
                  eq(schema.nodeYjsUpdates.nodeId, nodeId),
                  eq(schema.nodeYjsUpdates.collabGeneration, collabGeneration),
                ),
              ),
          ]);
          const snapSeq =
            snapRows[0] && snapRows[0].collabGeneration === collabGeneration
              ? snapRows[0].lastUpdateId
              : 0;
          const updateSeq = Number(updateMaxRows[0]?.maxId ?? 0) || 0;
          return Math.max(snapSeq, updateSeq);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    }

    return db.transaction((tx) => {
      const snapRow = tx
        .select({
          collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
          lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
        })
        .from(schema.nodeYjsSnapshots)
        .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
        .limit(1)
        .get();
      const updateMaxRow = tx
        .select({ maxId: sql<number | null>`MAX(${schema.nodeYjsUpdates.id})` })
        .from(schema.nodeYjsUpdates)
        .where(
          and(
            eq(schema.nodeYjsUpdates.nodeId, nodeId),
            eq(schema.nodeYjsUpdates.collabGeneration, collabGeneration),
          ),
        )
        .get();
      const snapSeq =
        snapRow && snapRow.collabGeneration === collabGeneration ? snapRow.lastUpdateId : 0;
      const updateSeq = Number(updateMaxRow?.maxId ?? 0) || 0;
      return Math.max(snapSeq, updateSeq);
    });
  }

  function applyUpdateToHotRoom(
    room: HotDocRoom,
    ctx: AuthContext,
    role: SpaceMemberRole,
    update: Uint8Array,
    opts: {
      collabGeneration: number;
      onDurable?: (seq: number) => void;
      onFailed?: (code: CollabErrorCode, message: string) => void;
    },
  ): PushDocUpdateResult {
    if (role === "viewer") {
      return {
        ok: false,
        code: "READ_ONLY",
        message: "Viewers cannot edit this document",
      };
    }
    if (room.isLocked) {
      return {
        ok: false,
        code: "NODE_LOCKED",
        message: "This document is locked",
      };
    }
    if (opts.collabGeneration !== room.collabGeneration) {
      return {
        ok: false,
        code: "STALE_GENERATION",
        message: "Document was updated externally; resync required",
        currentGeneration: room.collabGeneration,
      };
    }
    if (update.byteLength === 0 || update.byteLength > MAX_YJS_UPDATE_BYTES || !validateUpdateV1(update)) {
      return {
        ok: false,
        code: "INVALID_UPDATE",
        message: "Invalid CRDT update payload",
      };
    }

    try {
      Y.applyUpdate(room.doc, update);
    } catch {
      return {
        ok: false,
        code: "INVALID_UPDATE",
        message: "Invalid CRDT update payload",
      };
    }

    const copied = Uint8Array.from(update);
    let resolveDurable!: (seq: number | null) => void;
    const durablePromise = new Promise<number | null>((resolve) => {
      resolveDurable = resolve;
    });

    room.pendingUpdates.push({
      update: copied,
      createdBy: ctx.userId,
      onDurable: opts.onDurable,
      onFailed: opts.onFailed,
      resolveDurable,
    });
    room.pendingBytes += copied.byteLength;
    room.lastAuthor = ctx.userId;
    room.estimatedBytes += copied.byteLength;
    totalEstimatedBytes += copied.byteLength;
    touchRoom(room);

    dirtyRoomIds.add(room.nodeId);
    const shouldFlushNow =
      room.pendingUpdates.length >= ROOM_FLUSH_MAX_UPDATES ||
      room.pendingBytes >= ROOM_FLUSH_MAX_BYTES;
    scheduleGroupFlush(shouldFlushNow);
    scheduleIdleProjection(room);

    return {
      ok: true,
      accepted: true,
      alreadySeeded: false,
      nodeId: room.nodeId,
      spaceId: room.spaceId,
      role,
      isLocked: room.isLocked,
      collabGeneration: room.collabGeneration,
      seq: room.flushedSeq,
      contentVersion: room.contentVersion,
      durablePending: true,
      durablePromise,
    };
  }

  return {
    async loadDocState(ctx, nodeId, opts) {
      const access = await resolveNodeAccess(ctx, nodeId);
      if (!access.ok) return access;

      const { node, role } = access;
      const generationMismatch =
        opts?.clientGeneration !== undefined && opts.clientGeneration !== node.collabGeneration;

      let room = rooms.get(nodeId);
      if (room && !room.destroyed && room.collabGeneration !== node.collabGeneration) {
        destroyRoom(room);
        room = undefined;
      }

      if (room && !room.destroyed && room.hasState) {
        room.isLocked = node.isLocked;
        room.contentVersion = node.version;
        room.projectedSeq = Math.max(room.projectedSeq, node.collabProjectedSeq);
        touchRoom(room);

        let outgoingUpdate: Uint8Array;
        if (!generationMismatch && opts?.clientStateVector && opts.clientStateVector.byteLength > 0) {
          try {
            outgoingUpdate = Y.encodeStateAsUpdate(room.doc, opts.clientStateVector);
          } catch {
            outgoingUpdate = Y.encodeStateAsUpdate(room.doc);
          }
        } else {
          outgoingUpdate = Y.encodeStateAsUpdate(room.doc);
        }

        return {
          ok: true,
          nodeId,
          spaceId: node.spaceId,
          role,
          isLocked: node.isLocked,
          collabGeneration: node.collabGeneration,
          latestSeq: room.flushedSeq,
          projectedSeq: Math.max(room.projectedSeq, node.collabProjectedSeq),
          update: outgoingUpdate,
          stateVector: Y.encodeStateVector(room.doc),
          contentVersion: node.version,
          needsSeed: false,
          resetRequired: generationMismatch,
        };
      }

      // Cold join: single-flight hydration from DB (skips reading nodes.content unless needsSeed).
      const hydrated = await hydrateRoomFromDb(nodeId);
      if (!hydrated.node) {
        return { ok: false, code: "NOT_FOUND", message: "Document not found" };
      }

      const freshNode = hydrated.node;
      const freshMismatch =
        opts?.clientGeneration !== undefined &&
        opts.clientGeneration !== freshNode.collabGeneration;

      if (!hydrated.room) {
        return {
          ok: true,
          nodeId,
          spaceId: freshNode.spaceId,
          role,
          isLocked: freshNode.isLocked,
          collabGeneration: freshNode.collabGeneration,
          latestSeq: 0,
          projectedSeq: freshNode.collabProjectedSeq,
          update: null,
          stateVector: null,
          contentVersion: freshNode.version,
          needsSeed: true,
          seedContent: hydrated.seedContent ?? "",
          resetRequired: freshMismatch,
        };
      }

      const liveRoom = hydrated.room;
      let outgoingUpdate: Uint8Array;
      if (!freshMismatch && opts?.clientStateVector && opts.clientStateVector.byteLength > 0) {
        try {
          outgoingUpdate = Y.encodeStateAsUpdate(liveRoom.doc, opts.clientStateVector);
        } catch {
          outgoingUpdate = Y.encodeStateAsUpdate(liveRoom.doc);
        }
      } else {
        outgoingUpdate = Y.encodeStateAsUpdate(liveRoom.doc);
      }

      return {
        ok: true,
        nodeId,
        spaceId: freshNode.spaceId,
        role,
        isLocked: freshNode.isLocked,
        collabGeneration: freshNode.collabGeneration,
        latestSeq: liveRoom.flushedSeq,
        projectedSeq: Math.max(liveRoom.projectedSeq, freshNode.collabProjectedSeq),
        update: outgoingUpdate,
        stateVector: Y.encodeStateVector(liveRoom.doc),
        contentVersion: freshNode.version,
        needsSeed: false,
        resetRequired: freshMismatch,
      };
    },

    async pushDocUpdate(ctx, nodeId, update, opts) {
      if (ctx.authType === "mcp-token" && ctx.tokenScopes?.permission !== "write") {
        return {
          ok: false,
          code: "READ_ONLY",
          message: "Token does not have write permission",
        };
      }

      // Fast RAM-first path for live human room members (0 SQL on hot path!).
      if (!opts.seed && ctx.authType !== "mcp-token" && opts.joinedContext) {
        // Only await if an external REST/MCP override or seed is actively holding the node lock.
        const activeBarrier = seedChains.get(nodeId);
        if (activeBarrier) {
          await activeBarrier;
        }
        const hotRoom = rooms.get(nodeId);
        if (hotRoom && !hotRoom.destroyed && hotRoom.hasState && hotRoom.type === "doc") {
          return applyUpdateToHotRoom(hotRoom, ctx, opts.joinedContext.role, update, opts);
        }
      }

      const access = await resolveNodeAccess(ctx, nodeId);
      if (!access.ok) return access;

      if (access.node.type !== "doc") {
        return {
          ok: false,
          code: "INVALID_UPDATE",
          message: "CRDT updates are only supported for Markdown documents",
        };
      }
      if (access.role === "viewer") {
        return {
          ok: false,
          code: "READ_ONLY",
          message: "Viewers cannot edit this document",
        };
      }
      if (access.node.isLocked) {
        return {
          ok: false,
          code: "NODE_LOCKED",
          message: "This document is locked",
        };
      }
      if (opts.collabGeneration !== access.node.collabGeneration) {
        return {
          ok: false,
          code: "STALE_GENERATION",
          message: "Document was updated externally; resync required",
          currentGeneration: access.node.collabGeneration,
        };
      }
      if (update.byteLength === 0 || update.byteLength > MAX_YJS_UPDATE_BYTES || !validateUpdateV1(update)) {
        return {
          ok: false,
          code: "INVALID_UPDATE",
          message: "Invalid CRDT update payload",
        };
      }

      // Non-seed cold path: hydrate room into RAM once, then use RAM-first write-behind path.
      if (!opts.seed) {
        const activeBarrier = seedChains.get(nodeId);
        if (activeBarrier) {
          await activeBarrier;
        }
        let room = rooms.get(nodeId);
        if (!room || room.destroyed || !room.hasState || room.collabGeneration !== access.node.collabGeneration) {
          const hydrated = await hydrateRoomFromDb(nodeId);
          room = hydrated.room ?? undefined;
          if (!room) {
            const doc = new Y.Doc({ gc: true });
            room = installRoom({
              nodeId: access.node.id,
              spaceId: access.node.spaceId,
              type: access.node.type,
              collabGeneration: access.node.collabGeneration,
              contentVersion: access.node.version,
              isLocked: access.node.isLocked,
              doc,
              hasState: true,
              flushedSeq: 0,
              projectedSeq: access.node.collabProjectedSeq,
              lastAuthor: null,
              pendingUpdates: [],
              pendingBytes: 0,
              uncompactedRowCount: 0,
              activeMembers: memberCounts.get(access.node.id) ?? 0,
              estimatedBytes: 4096,
              projectionTimer: null,
              projectionMaxWaitTimer: null,
              flushChain: Promise.resolve(),
              destroyed: false,
            });
          }
        }
        return applyUpdateToHotRoom(room, ctx, access.role, update, opts);
      }

      // Seed path (once per generation): serialize atomically to detect concurrent first-seed races.
      return withNodeWriteLock(nodeId, async () => {
        const now = new Date().toISOString();
        const result: PushDocUpdateResult =
          dialect === "postgres"
            ? await (db as unknown as PgMerakDb).transaction(async (pgTx) => {
                const tx = pgTx as unknown as MerakDb;
                await pgTx.execute(sql`SELECT 1 FROM nodes WHERE id = ${nodeId} FOR UPDATE`);

                const currentRows = await tx
                  .select({
                    collabGeneration: schema.nodes.collabGeneration,
                    collabProjectedSeq: schema.nodes.collabProjectedSeq,
                    version: schema.nodes.version,
                    isLocked: schema.nodes.isLocked,
                    type: schema.nodes.type,
                  })
                  .from(schema.nodes)
                  .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
                  .limit(1);

                const fresh = currentRows[0];
                if (!fresh) {
                  return { ok: false, code: "NOT_FOUND", message: "Document not found" };
                }
                if (fresh.type !== "doc") {
                  return {
                    ok: false,
                    code: "INVALID_UPDATE",
                    message: "CRDT updates are only supported for Markdown documents",
                  };
                }
                if (fresh.isLocked) {
                  return { ok: false, code: "NODE_LOCKED", message: "This document is locked" };
                }
                if (fresh.collabGeneration !== opts.collabGeneration) {
                  return {
                    ok: false,
                    code: "STALE_GENERATION",
                    message: "Document was updated externally; resync required",
                    currentGeneration: fresh.collabGeneration,
                  };
                }
                if (opts.contentVersion !== undefined && opts.contentVersion !== fresh.version) {
                  return {
                    ok: false,
                    code: "STALE_GENERATION",
                    message: "Document content changed before seed; resync required",
                    currentGeneration: fresh.collabGeneration,
                  };
                }

                const [snapshots, updates] = await Promise.all([
                  tx
                    .select({
                      collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                      lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
                      state: schema.nodeYjsSnapshots.state,
                      stateVector: schema.nodeYjsSnapshots.stateVector,
                      updatedBy: schema.nodeYjsSnapshots.updatedBy,
                    })
                    .from(schema.nodeYjsSnapshots)
                    .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
                    .limit(1),
                  tx
                    .select({
                      id: schema.nodeYjsUpdates.id,
                      updateData: schema.nodeYjsUpdates.updateData,
                      createdBy: schema.nodeYjsUpdates.createdBy,
                    })
                    .from(schema.nodeYjsUpdates)
                    .where(
                      and(
                        eq(schema.nodeYjsUpdates.nodeId, nodeId),
                        eq(schema.nodeYjsUpdates.collabGeneration, fresh.collabGeneration),
                      ),
                    )
                    .orderBy(asc(schema.nodeYjsUpdates.id)),
                ]);

                const existing = hydrateDocFromRows(fresh.collabGeneration, snapshots[0], updates);
                if (existing) {
                  const existingState = Y.encodeStateAsUpdate(existing.doc);
                  const existingStateVector = Y.encodeStateVector(existing.doc);
                  existing.doc.destroy();
                  return {
                    ok: true,
                    accepted: false,
                    alreadySeeded: true,
                    nodeId,
                    spaceId: access.node.spaceId,
                    role: access.role,
                    isLocked: fresh.isLocked,
                    collabGeneration: fresh.collabGeneration,
                    latestSeq: existing.latestSeq,
                    projectedSeq: fresh.collabProjectedSeq,
                    contentVersion: fresh.version,
                    existingState,
                    existingStateVector,
                  };
                }

                const inserted = await tx
                  .insert(schema.nodeYjsUpdates)
                  .values({
                    nodeId,
                    collabGeneration: fresh.collabGeneration,
                    updateData: Buffer.from(update),
                    createdBy: ctx.userId,
                    createdAt: now,
                  })
                  .returning({ id: schema.nodeYjsUpdates.id });

                const seq = inserted[0]!.id;
                await tx
                  .update(schema.nodes)
                  .set({ collabProjectedSeq: seq })
                  .where(
                    and(
                      eq(schema.nodes.id, nodeId),
                      eq(schema.nodes.collabGeneration, fresh.collabGeneration),
                      eq(schema.nodes.collabProjectedSeq, 0),
                    ),
                  );

                return {
                  ok: true,
                  accepted: true,
                  alreadySeeded: false,
                  nodeId,
                  spaceId: access.node.spaceId,
                  role: access.role,
                  isLocked: fresh.isLocked,
                  collabGeneration: fresh.collabGeneration,
                  seq,
                  contentVersion: fresh.version,
                  durablePending: false,
                  durablePromise: Promise.resolve(seq),
                };
              })
            : db.transaction((tx): PushDocUpdateResult => {
                const fresh = tx
                  .select({
                    collabGeneration: schema.nodes.collabGeneration,
                    collabProjectedSeq: schema.nodes.collabProjectedSeq,
                    version: schema.nodes.version,
                    isLocked: schema.nodes.isLocked,
                    type: schema.nodes.type,
                  })
                  .from(schema.nodes)
                  .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
                  .limit(1)
                  .get();

                if (!fresh) {
                  return { ok: false, code: "NOT_FOUND", message: "Document not found" };
                }
                if (fresh.type !== "doc") {
                  return {
                    ok: false,
                    code: "INVALID_UPDATE",
                    message: "CRDT updates are only supported for Markdown documents",
                  };
                }
                if (fresh.isLocked) {
                  return { ok: false, code: "NODE_LOCKED", message: "This document is locked" };
                }
                if (fresh.collabGeneration !== opts.collabGeneration) {
                  return {
                    ok: false,
                    code: "STALE_GENERATION",
                    message: "Document was updated externally; resync required",
                    currentGeneration: fresh.collabGeneration,
                  };
                }
                if (opts.contentVersion !== undefined && opts.contentVersion !== fresh.version) {
                  return {
                    ok: false,
                    code: "STALE_GENERATION",
                    message: "Document content changed before seed; resync required",
                    currentGeneration: fresh.collabGeneration,
                  };
                }

                const snapshot = tx
                  .select({
                    collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                    lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
                    state: schema.nodeYjsSnapshots.state,
                    stateVector: schema.nodeYjsSnapshots.stateVector,
                    updatedBy: schema.nodeYjsSnapshots.updatedBy,
                  })
                  .from(schema.nodeYjsSnapshots)
                  .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
                  .limit(1)
                  .get();

                const updates = tx
                  .select({
                    id: schema.nodeYjsUpdates.id,
                    updateData: schema.nodeYjsUpdates.updateData,
                    createdBy: schema.nodeYjsUpdates.createdBy,
                  })
                  .from(schema.nodeYjsUpdates)
                  .where(
                    and(
                      eq(schema.nodeYjsUpdates.nodeId, nodeId),
                      eq(schema.nodeYjsUpdates.collabGeneration, fresh.collabGeneration),
                    ),
                  )
                  .orderBy(asc(schema.nodeYjsUpdates.id))
                  .all();

                const existing = hydrateDocFromRows(fresh.collabGeneration, snapshot, updates);
                if (existing) {
                  const existingState = Y.encodeStateAsUpdate(existing.doc);
                  const existingStateVector = Y.encodeStateVector(existing.doc);
                  existing.doc.destroy();
                  return {
                    ok: true,
                    accepted: false,
                    alreadySeeded: true,
                    nodeId,
                    spaceId: access.node.spaceId,
                    role: access.role,
                    isLocked: fresh.isLocked,
                    collabGeneration: fresh.collabGeneration,
                    latestSeq: existing.latestSeq,
                    projectedSeq: fresh.collabProjectedSeq,
                    contentVersion: fresh.version,
                    existingState,
                    existingStateVector,
                  };
                }

                const inserted = tx
                  .insert(schema.nodeYjsUpdates)
                  .values({
                    nodeId,
                    collabGeneration: fresh.collabGeneration,
                    updateData: Buffer.from(update),
                    createdBy: ctx.userId,
                    createdAt: now,
                  })
                  .returning({ id: schema.nodeYjsUpdates.id })
                  .get();

                const seq = inserted.id;
                tx.update(schema.nodes)
                  .set({ collabProjectedSeq: seq })
                  .where(
                    and(
                      eq(schema.nodes.id, nodeId),
                      eq(schema.nodes.collabGeneration, fresh.collabGeneration),
                      eq(schema.nodes.collabProjectedSeq, 0),
                    ),
                  )
                  .run();

                return {
                  ok: true,
                  accepted: true,
                  alreadySeeded: false,
                  nodeId,
                  spaceId: access.node.spaceId,
                  role: access.role,
                  isLocked: fresh.isLocked,
                  collabGeneration: fresh.collabGeneration,
                  seq,
                  contentVersion: fresh.version,
                  durablePending: false,
                  durablePromise: Promise.resolve(seq),
                };
              });

        if (result.ok && result.accepted) {
          const doc = new Y.Doc({ gc: true });
          Y.applyUpdate(doc, update);
          installRoom({
            nodeId,
            spaceId: access.node.spaceId,
            type: "doc",
            collabGeneration: result.collabGeneration,
            contentVersion: result.contentVersion,
            isLocked: result.isLocked,
            doc,
            hasState: true,
            flushedSeq: result.seq,
            projectedSeq: result.seq,
            lastAuthor: ctx.userId,
            pendingUpdates: [],
            pendingBytes: 0,
            uncompactedRowCount: 1,
            activeMembers: memberCounts.get(nodeId) ?? 0,
            estimatedBytes: Math.max(update.byteLength * 2, 4096),
            projectionTimer: null,
            projectionMaxWaitTimer: null,
            flushChain: Promise.resolve(),
            destroyed: false,
          });
          opts.onDurable?.(result.seq);
        }
        return result;
      });
    },

    withNodeWriteLock,

    async commitExternalDocOverride<TRow>(opts: {
      nodeId: string;
      expectedGeneration: number;
      expectedProjectedSeq: number;
      executePg: (tx: MerakDb) => Promise<TRow | undefined>;
      executeSqlite: (tx: MerakDb) => TRow | undefined;
    }): Promise<
      { ok: true; row: TRow } | { ok: false; reason: "CONCURRENT_COLLAB_EDIT" | "CONFLICT" }
    > {
      // Flush any buffered RAM updates first so concurrent live edits are never overwritten silently.
      await flushRoomNow(opts.nodeId);

      const outcome =
        dialect === "postgres"
          ? await (db as unknown as PgMerakDb).transaction(async (pgTx) => {
              const tx = pgTx as unknown as MerakDb;
              await pgTx.execute(sql`SELECT 1 FROM nodes WHERE id = ${opts.nodeId} FOR UPDATE`);

              const [snapRows, updateMaxRows] = await Promise.all([
                tx
                  .select({
                    collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                    lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
                  })
                  .from(schema.nodeYjsSnapshots)
                  .where(eq(schema.nodeYjsSnapshots.nodeId, opts.nodeId))
                  .limit(1),
                tx
                  .select({ maxId: sql<number | null>`MAX(${schema.nodeYjsUpdates.id})` })
                  .from(schema.nodeYjsUpdates)
                  .where(
                    and(
                      eq(schema.nodeYjsUpdates.nodeId, opts.nodeId),
                      eq(schema.nodeYjsUpdates.collabGeneration, opts.expectedGeneration),
                    ),
                  ),
              ]);
              const snapSeq =
                snapRows[0] && snapRows[0].collabGeneration === opts.expectedGeneration
                  ? snapRows[0].lastUpdateId
                  : 0;
              const latestSeq = Math.max(snapSeq, Number(updateMaxRows[0]?.maxId ?? 0) || 0);
              if (latestSeq > opts.expectedProjectedSeq) {
                return { ok: false as const, reason: "CONCURRENT_COLLAB_EDIT" as const };
              }

              const row = await opts.executePg(tx);
              if (!row) {
                return { ok: false as const, reason: "CONFLICT" as const };
              }
              return { ok: true as const, row };
            })
          : db.transaction((tx) => {
              const snapRow = tx
                .select({
                  collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
                  lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
                })
                .from(schema.nodeYjsSnapshots)
                .where(eq(schema.nodeYjsSnapshots.nodeId, opts.nodeId))
                .limit(1)
                .get();
              const updateMaxRow = tx
                .select({ maxId: sql<number | null>`MAX(${schema.nodeYjsUpdates.id})` })
                .from(schema.nodeYjsUpdates)
                .where(
                  and(
                    eq(schema.nodeYjsUpdates.nodeId, opts.nodeId),
                    eq(schema.nodeYjsUpdates.collabGeneration, opts.expectedGeneration),
                  ),
                )
                .get();
              const snapSeq =
                snapRow && snapRow.collabGeneration === opts.expectedGeneration
                  ? snapRow.lastUpdateId
                  : 0;
              const latestSeq = Math.max(snapSeq, Number(updateMaxRow?.maxId ?? 0) || 0);
              if (latestSeq > opts.expectedProjectedSeq) {
                return { ok: false as const, reason: "CONCURRENT_COLLAB_EDIT" as const };
              }

              const row = opts.executeSqlite(tx as unknown as MerakDb);
              if (!row) {
                return { ok: false as const, reason: "CONFLICT" as const };
              }
              return { ok: true as const, row };
            });

      if (outcome.ok) {
        const staleRoom = rooms.get(opts.nodeId);
        if (staleRoom) {
          destroyRoom(staleRoom);
        }
      }
      return outcome;
    },

    getLatestCommittedSeq,

    async getUnprojectedMarkdown(nodeId, collabGeneration, projectedSeq) {
      const hotRoom = rooms.get(nodeId);
      if (hotRoom && !hotRoom.destroyed && hotRoom.hasState && hotRoom.collabGeneration === collabGeneration) {
        if (hotRoom.pendingUpdates.length > 0) {
          await flushRoomNow(nodeId);
        }
        if (!hotRoom.destroyed && hotRoom.collabGeneration === collabGeneration) {
          if (hotRoom.flushedSeq <= projectedSeq) {
            return null;
          }
          // Project straight from the resident Y.Doc without DB reads or Y.Doc rehydration.
          const markdown = projectYjsDocToMarkdown(hotRoom.doc);
          if (markdown === null) {
            return null;
          }
          return {
            latestSeq: hotRoom.flushedSeq,
            markdown,
            updatedBy: hotRoom.lastAuthor,
          };
        }
      }

      const latestSeq = await getLatestCommittedSeq(nodeId, collabGeneration);
      if (latestSeq <= projectedSeq) {
        return null;
      }
      const hydrated = await readColdMergedDoc(nodeId, collabGeneration);
      if (!hydrated) {
        return null;
      }
      try {
        if (hydrated.latestSeq <= projectedSeq) {
          return null;
        }
        const markdown = projectYjsDocToMarkdown(hydrated.doc) ??
          projectYjsUpdateToMarkdown(Y.encodeStateAsUpdate(hydrated.doc));
        if (markdown === null) {
          return null;
        }
        return {
          latestSeq: hydrated.latestSeq,
          markdown,
          updatedBy: hydrated.lastAuthor,
        };
      } finally {
        hydrated.doc.destroy();
      }
    },

    compactNode,
    compactPendingNodes,

    async clearNodeState(nodeId, supersededBeforeGeneration) {
      const room = rooms.get(nodeId);
      if (
        room &&
        (supersededBeforeGeneration === undefined ||
          room.collabGeneration < supersededBeforeGeneration)
      ) {
        destroyRoom(room);
      }

      if (supersededBeforeGeneration !== undefined) {
        await Promise.all([
          db
            .delete(schema.nodeYjsUpdates)
            .where(
              and(
                eq(schema.nodeYjsUpdates.nodeId, nodeId),
                lt(schema.nodeYjsUpdates.collabGeneration, supersededBeforeGeneration),
              ),
            ),
          db
            .delete(schema.nodeYjsSnapshots)
            .where(
              and(
                eq(schema.nodeYjsSnapshots.nodeId, nodeId),
                lt(schema.nodeYjsSnapshots.collabGeneration, supersededBeforeGeneration),
              ),
            ),
        ]);
        return;
      }

      await Promise.all([
        db.delete(schema.nodeYjsUpdates).where(eq(schema.nodeYjsUpdates.nodeId, nodeId)),
        db.delete(schema.nodeYjsSnapshots).where(eq(schema.nodeYjsSnapshots.nodeId, nodeId)),
      ]);
    },

    setOnNodeCompacted(handler) {
      onNodeCompactedHandler = handler;
    },

    startCompactionScheduler() {
      if (compactionTimer) return;
      compactionTimer = setInterval(() => {
        if (periodicRunning) return;
        periodicRunning = true;
        void compactPendingNodes()
          .catch((err) => {
            console.error("[merak:collab] periodic compaction failed:", err);
          })
          .finally(() => {
            periodicRunning = false;
          });
      }, COMPACT_INTERVAL_MS);
      compactionTimer.unref();
    },

    stopCompactionScheduler() {
      if (compactionTimer) {
        clearInterval(compactionTimer);
        compactionTimer = null;
      }
    },

    onRoomMemberJoin(nodeId) {
      const next = (memberCounts.get(nodeId) ?? 0) + 1;
      memberCounts.set(nodeId, next);
      const room = rooms.get(nodeId);
      if (room && !room.destroyed) {
        room.activeMembers = next;
        touchRoom(room);
      }
    },

    onRoomMemberLeave(nodeId) {
      const prev = memberCounts.get(nodeId) ?? 0;
      const next = Math.max(0, prev - 1);
      if (next === 0) {
        memberCounts.delete(nodeId);
      } else {
        memberCounts.set(nodeId, next);
      }

      const room = rooms.get(nodeId);
      if (room && !room.destroyed) {
        room.activeMembers = next;
        if (next === 0) {
          // Room became empty: flush buffered edits immediately and trigger Markdown projection.
          void flushRoomNow(nodeId)
            .then(() => {
              triggerRoomProjection(nodeId);
              evictIfOverBudget();
            })
            .catch((err) => {
              console.error(`[merak:collab] room-leave flush failed for ${nodeId}:`, err);
            });
        }
      }
    },

    setNodeLocked(nodeId, isLocked, contentVersion) {
      const room = rooms.get(nodeId);
      if (room && !room.destroyed) {
        room.isLocked = isLocked;
        if (contentVersion !== undefined) {
          room.contentVersion = contentVersion;
        }
      }
    },

    updateRoomMeta(nodeId, meta) {
      const room = rooms.get(nodeId);
      if (room && !room.destroyed) {
        if (meta.isLocked !== undefined) {
          room.isLocked = meta.isLocked;
        }
        if (meta.contentVersion !== undefined) {
          room.contentVersion = meta.contentVersion;
        }
      }
    },

    markProjectedSeq(nodeId, collabGeneration, projectedSeq) {
      const room = rooms.get(nodeId);
      if (room && !room.destroyed && room.collabGeneration === collabGeneration) {
        room.projectedSeq = Math.max(room.projectedSeq, projectedSeq);
      }
    },

    invalidateRoom(nodeId) {
      const room = rooms.get(nodeId);
      if (room) {
        destroyRoom(room);
      }
    },

    flushNode: flushRoomNow,

    async flushAllAndShutdown() {
      if (groupFlushDebounceTimer) {
        clearTimeout(groupFlushDebounceTimer);
        groupFlushDebounceTimer = null;
      }
      if (groupFlushMaxWaitTimer) {
        clearTimeout(groupFlushMaxWaitTimer);
        groupFlushMaxWaitTimer = null;
      }

      for (const room of rooms.values()) {
        clearRoomTimers(room);
      }

      await flushDirtyRooms();
      await Promise.allSettled(
        Array.from(rooms.keys()).map((nodeId) => flushRoomNow(nodeId)),
      );
    },
  };
}

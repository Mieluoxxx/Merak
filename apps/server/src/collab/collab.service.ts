import type { SpaceMemberRole } from "@merak/shared";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { MerakDb } from "../auth/index.js";
import { canAccessSpace, isMcpTokenActive } from "../auth/middleware.js";
import { dbDialect, type PgMerakDb } from "../db/client.js";
import * as schema from "../db/schema.js";
import type { DbProvider } from "../env.js";
import type { AuthContext } from "../services/types.js";
import {
  compactSnapshotV1,
  diffUpdateV1,
  encodeStateVectorFromUpdateV1,
  mergeUpdatesV1,
  validateUpdateV1,
} from "./yjs-codec.js";
import { projectYjsUpdateToMarkdown } from "./yjs-markdown.js";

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
}

const COMPACT_IMMEDIATE_THRESHOLD = 25;
const COMPACT_BATCH_LIMIT = 200;
const COMPACT_INTERVAL_MS = 20_000;

function toUint8Array(buf: Buffer | Uint8Array): Uint8Array {
  return buf instanceof Uint8Array && !(buf instanceof Buffer)
    ? buf
    : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

interface MergedBinaryState {
  state: Uint8Array;
  stateVector: Uint8Array;
  latestSeq: number;
  lastAuthor: string | null;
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

function mergeSnapshotAndUpdates(
  collabGeneration: number,
  snapshotRow: RawSnapshotRow | undefined,
  updates: RawUpdateRow[],
): MergedBinaryState | null {
  const snapshot =
    snapshotRow && snapshotRow.collabGeneration === collabGeneration ? snapshotRow : undefined;

  if (!snapshot && updates.length === 0) {
    return null;
  }

  const latestUpdate = updates.length > 0 ? updates[updates.length - 1] : undefined;
  const latestSeq = Math.max(snapshot?.lastUpdateId ?? 0, latestUpdate?.id ?? 0);
  const lastAuthor = latestUpdate?.createdBy ?? snapshot?.updatedBy ?? null;

  if (snapshot && updates.length === 0) {
    return {
      state: toUint8Array(snapshot.state),
      stateVector: toUint8Array(snapshot.stateVector),
      latestSeq,
      lastAuthor,
    };
  }

  const parts: Uint8Array[] = [];
  if (snapshot) {
    parts.push(toUint8Array(snapshot.state));
  }
  for (const row of updates) {
    parts.push(toUint8Array(row.updateData));
  }

  const merged = mergeUpdatesV1(parts);
  const stateVector = encodeStateVectorFromUpdateV1(merged);
  return { state: merged, stateVector, latestSeq, lastAuthor };
}

export function createCollabService(
  db: MerakDb,
  opts?: { dialect?: DbProvider },
): CollabService {
  const dialect = opts?.dialect ?? dbDialect;
  const pendingCounts = new Map<string, number>();
  const compactingNodes = new Set<string>();
  const seedChains = new Map<string, Promise<void>>();
  let compactionTimer: ReturnType<typeof setInterval> | null = null;
  let periodicRunning = false;
  let onNodeCompactedHandler: ((nodeId: string) => Promise<void>) | null = null;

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
    | {
        ok: true;
        node: {
          id: string;
          spaceId: string;
          version: number;
          collabGeneration: number;
          collabProjectedSeq: number;
          isLocked: boolean;
          type: string;
        };
        role: SpaceMemberRole;
      }
    | {
        ok: false;
        code: CollabErrorCode;
        message: string;
      }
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
   * Reads snapshot + update log from a single consistent database snapshot so concurrent
   * compaction can never cause a torn read between an older snapshot and a pruned log.
   */
  async function readMergedBinary(
    nodeId: string,
    collabGeneration: number,
  ): Promise<MergedBinaryState | null> {
    if (dialect === "postgres") {
      return (db as unknown as PgMerakDb).transaction(
        async (pgTx) => {
          const tx = pgTx as unknown as MerakDb;
          const snapshots = await tx
            .select({
              collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
              lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
              state: schema.nodeYjsSnapshots.state,
              stateVector: schema.nodeYjsSnapshots.stateVector,
              updatedBy: schema.nodeYjsSnapshots.updatedBy,
            })
            .from(schema.nodeYjsSnapshots)
            .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
            .limit(1);

          const updates = await tx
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
            .orderBy(asc(schema.nodeYjsUpdates.id));

          return mergeSnapshotAndUpdates(collabGeneration, snapshots[0], updates);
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

      return mergeSnapshotAndUpdates(collabGeneration, snapshot, updates);
    });
  }

  /**
   * Reads node access + Yjs snapshot + updates in one consistent transaction so joiners
   * never observe mismatched generation or torn compaction state.
   */
  async function readConsistentDocJoinView(
    ctx: AuthContext,
    nodeId: string,
  ): Promise<
    | {
        ok: true;
        node: {
          id: string;
          spaceId: string;
          version: number;
          collabGeneration: number;
          collabProjectedSeq: number;
          content: string;
          isLocked: boolean;
          type: string;
        };
        role: SpaceMemberRole;
        merged: MergedBinaryState | null;
      }
    | {
        ok: false;
        code: CollabErrorCode;
        message: string;
      }
  > {
    if (!(await isMcpTokenActive(db, ctx))) {
      return { ok: false, code: "FORBIDDEN", message: "MCP token revoked or expired" };
    }

    if (dialect === "postgres") {
      return (db as unknown as PgMerakDb).transaction(
        async (pgTx) => {
          const tx = pgTx as unknown as MerakDb;
          const rows = await tx
            .select({
              id: schema.nodes.id,
              spaceId: schema.nodes.spaceId,
              version: schema.nodes.version,
              collabGeneration: schema.nodes.collabGeneration,
              collabProjectedSeq: schema.nodes.collabProjectedSeq,
              content: schema.nodes.content,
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
            return { ok: false as const, code: "NOT_FOUND" as const, message: "Document not found" };
          }
          if (!canAccessSpace(ctx, row.spaceId)) {
            return { ok: false as const, code: "FORBIDDEN" as const, message: "Forbidden space" };
          }

          const snapshots = await tx
            .select({
              collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
              lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
              state: schema.nodeYjsSnapshots.state,
              stateVector: schema.nodeYjsSnapshots.stateVector,
              updatedBy: schema.nodeYjsSnapshots.updatedBy,
            })
            .from(schema.nodeYjsSnapshots)
            .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
            .limit(1);

          const updates = await tx
            .select({
              id: schema.nodeYjsUpdates.id,
              updateData: schema.nodeYjsUpdates.updateData,
              createdBy: schema.nodeYjsUpdates.createdBy,
            })
            .from(schema.nodeYjsUpdates)
            .where(
              and(
                eq(schema.nodeYjsUpdates.nodeId, nodeId),
                eq(schema.nodeYjsUpdates.collabGeneration, row.collabGeneration),
              ),
            )
            .orderBy(asc(schema.nodeYjsUpdates.id));

          return {
            ok: true as const,
            node: {
              id: row.id,
              spaceId: row.spaceId,
              version: row.version,
              collabGeneration: row.collabGeneration,
              collabProjectedSeq: row.collabProjectedSeq,
              content: row.content,
              isLocked: row.isLocked,
              type: row.type,
            },
            role: row.role,
            merged: mergeSnapshotAndUpdates(row.collabGeneration, snapshots[0], updates),
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    }

    return db.transaction((tx) => {
      const row = tx
        .select({
          id: schema.nodes.id,
          spaceId: schema.nodes.spaceId,
          version: schema.nodes.version,
          collabGeneration: schema.nodes.collabGeneration,
          collabProjectedSeq: schema.nodes.collabProjectedSeq,
          content: schema.nodes.content,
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
        .limit(1)
        .get();

      if (!row) {
        return { ok: false as const, code: "NOT_FOUND" as const, message: "Document not found" };
      }
      if (!canAccessSpace(ctx, row.spaceId)) {
        return { ok: false as const, code: "FORBIDDEN" as const, message: "Forbidden space" };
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
            eq(schema.nodeYjsUpdates.collabGeneration, row.collabGeneration),
          ),
        )
        .orderBy(asc(schema.nodeYjsUpdates.id))
        .all();

      return {
        ok: true as const,
        node: {
          id: row.id,
          spaceId: row.spaceId,
          version: row.version,
          collabGeneration: row.collabGeneration,
          collabProjectedSeq: row.collabProjectedSeq,
          content: row.content,
          isLocked: row.isLocked,
          type: row.type,
        },
        role: row.role,
        merged: mergeSnapshotAndUpdates(row.collabGeneration, snapshot, updates),
      };
    });
  }

  async function compactNode(nodeId: string): Promise<boolean> {
    if (compactingNodes.has(nodeId)) return false;
    compactingNodes.add(nodeId);
    try {
      let compactedCount = 0;

      if (dialect === "postgres") {
        // Lock the node row in Postgres so concurrent compactors or external resets serialize cleanly.
        await (db as unknown as PgMerakDb).transaction(async (pgTx) => {
          const tx = pgTx as unknown as MerakDb;
          await pgTx.execute(sql`SELECT 1 FROM nodes WHERE id = ${nodeId} FOR UPDATE`);

          const nodeRows = await tx
            .select({
              version: schema.nodes.version,
              collabGeneration: schema.nodes.collabGeneration,
            })
            .from(schema.nodes)
            .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
            .limit(1);

          const nodeRow = nodeRows[0];
          if (!nodeRow) {
            pendingCounts.delete(nodeId);
            return;
          }

          await tx
            .delete(schema.nodeYjsUpdates)
            .where(
              and(
                eq(schema.nodeYjsUpdates.nodeId, nodeId),
                lt(schema.nodeYjsUpdates.collabGeneration, nodeRow.collabGeneration),
              ),
            );

          const pending = await tx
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
            .limit(COMPACT_BATCH_LIMIT);

          if (pending.length === 0) {
            pendingCounts.delete(nodeId);
            return;
          }

          const updateIds = pending.map((r) => r.id);
          const maxUpdateId = updateIds[updateIds.length - 1]!;
          const lastAuthor = pending[pending.length - 1]!.createdBy;

          const existingSnapshots = await tx
            .select({
              collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
              lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
              state: schema.nodeYjsSnapshots.state,
            })
            .from(schema.nodeYjsSnapshots)
            .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
            .limit(1);

          const matchingSnapshot =
            existingSnapshots[0] &&
            existingSnapshots[0].collabGeneration === nodeRow.collabGeneration
              ? existingSnapshots[0]
              : undefined;

          const parts: Uint8Array[] = [];
          if (matchingSnapshot) {
            parts.push(toUint8Array(matchingSnapshot.state));
          }
          for (const row of pending) {
            parts.push(toUint8Array(row.updateData));
          }

          const { state, stateVector } = compactSnapshotV1(parts);
          const now = new Date().toISOString();
          const nextLastUpdateId = Math.max(matchingSnapshot?.lastUpdateId ?? 0, maxUpdateId);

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
                inArray(schema.nodeYjsUpdates.id, updateIds),
              ),
            );

          compactedCount = pending.length;
        });
      } else {
        // better-sqlite3 requires synchronous callbacks inside db.transaction().
        db.transaction((tx) => {
          const nodeRow = tx
            .select({
              version: schema.nodes.version,
              collabGeneration: schema.nodes.collabGeneration,
            })
            .from(schema.nodes)
            .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
            .limit(1)
            .get();

          if (!nodeRow) {
            pendingCounts.delete(nodeId);
            return;
          }

          tx.delete(schema.nodeYjsUpdates)
            .where(
              and(
                eq(schema.nodeYjsUpdates.nodeId, nodeId),
                lt(schema.nodeYjsUpdates.collabGeneration, nodeRow.collabGeneration),
              ),
            )
            .run();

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

          if (pending.length === 0) {
            pendingCounts.delete(nodeId);
            return;
          }

          const updateIds = pending.map((r) => r.id);
          const maxUpdateId = updateIds[updateIds.length - 1]!;
          const lastAuthor = pending[pending.length - 1]!.createdBy;

          const existingSnapshot = tx
            .select({
              collabGeneration: schema.nodeYjsSnapshots.collabGeneration,
              lastUpdateId: schema.nodeYjsSnapshots.lastUpdateId,
              state: schema.nodeYjsSnapshots.state,
            })
            .from(schema.nodeYjsSnapshots)
            .where(eq(schema.nodeYjsSnapshots.nodeId, nodeId))
            .limit(1)
            .get();

          const matchingSnapshot =
            existingSnapshot && existingSnapshot.collabGeneration === nodeRow.collabGeneration
              ? existingSnapshot
              : undefined;

          const parts: Uint8Array[] = [];
          if (matchingSnapshot) {
            parts.push(toUint8Array(matchingSnapshot.state));
          }
          for (const row of pending) {
            parts.push(toUint8Array(row.updateData));
          }

          const { state, stateVector } = compactSnapshotV1(parts);
          const now = new Date().toISOString();
          const nextLastUpdateId = Math.max(matchingSnapshot?.lastUpdateId ?? 0, maxUpdateId);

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
                inArray(schema.nodeYjsUpdates.id, updateIds),
              ),
            )
            .run();

          compactedCount = pending.length;
        });
      }

      if (compactedCount > 0) {
        const remaining = (pendingCounts.get(nodeId) ?? 0) - compactedCount;
        if (remaining <= 0) {
          pendingCounts.delete(nodeId);
        } else {
          pendingCounts.set(nodeId, remaining);
        }
        if (onNodeCompactedHandler) {
          void onNodeCompactedHandler(nodeId).catch((err) => {
            console.error(`[merak:collab] post-compaction projection failed for ${nodeId}:`, err);
          });
        }
        return true;
      }
      return false;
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

  return {
    async loadDocState(ctx, nodeId, opts) {
      const view = await readConsistentDocJoinView(ctx, nodeId);
      if (!view.ok) return view;

      const generationMismatch =
        opts?.clientGeneration !== undefined &&
        opts.clientGeneration !== view.node.collabGeneration;

      const merged = view.merged;
      if (!merged) {
        return {
          ok: true,
          nodeId,
          spaceId: view.node.spaceId,
          role: view.role,
          isLocked: view.node.isLocked,
          collabGeneration: view.node.collabGeneration,
          latestSeq: 0,
          projectedSeq: view.node.collabProjectedSeq,
          update: null,
          stateVector: null,
          contentVersion: view.node.version,
          needsSeed: true,
          seedContent: view.node.content,
          resetRequired: generationMismatch,
        };
      }

      let outgoingUpdate = merged.state;
      if (!generationMismatch && opts?.clientStateVector && opts.clientStateVector.byteLength > 0) {
        try {
          outgoingUpdate = diffUpdateV1(merged.state, opts.clientStateVector);
        } catch {
          outgoingUpdate = merged.state;
        }
      }

      return {
        ok: true,
        nodeId,
        spaceId: view.node.spaceId,
        role: view.role,
        isLocked: view.node.isLocked,
        collabGeneration: view.node.collabGeneration,
        latestSeq: merged.latestSeq,
        projectedSeq: view.node.collabProjectedSeq,
        update: outgoingUpdate,
        stateVector: merged.stateVector,
        contentVersion: view.node.version,
        needsSeed: false,
        resetRequired: generationMismatch,
      };
    },

    async pushDocUpdate(ctx, nodeId, update, opts) {
      // Enforce MCP token write scope identically to REST node mutations.
      if (ctx.authType === "mcp-token" && ctx.tokenScopes?.permission !== "write") {
        return {
          ok: false,
          code: "READ_ONLY",
          message: "Token does not have write permission",
        };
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

      if (!validateUpdateV1(update)) {
        return {
          ok: false,
          code: "INVALID_UPDATE",
          message: "Invalid CRDT update payload",
        };
      }

      // Serialize CRDT inserts against external REST/MCP content overrides per document.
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

                if (opts.seed) {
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

                  const existing = mergeSnapshotAndUpdates(
                    fresh.collabGeneration,
                    snapshots[0],
                    updates,
                  );
                  if (existing) {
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
                      existingState: existing.state,
                      existingStateVector: existing.stateVector,
                    };
                  }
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
                if (opts.seed) {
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
                }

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

                if (opts.seed) {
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

                  const existing = mergeSnapshotAndUpdates(
                    fresh.collabGeneration,
                    snapshot,
                    updates,
                  );
                  if (existing) {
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
                      existingState: existing.state,
                      existingStateVector: existing.stateVector,
                    };
                  }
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
                if (opts.seed) {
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
                }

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
                };
              });

        if (result.ok && result.accepted) {
          const nextCount = (pendingCounts.get(nodeId) ?? 0) + 1;
          pendingCounts.set(nodeId, nextCount);
          if (!opts.seed && nextCount >= COMPACT_IMMEDIATE_THRESHOLD) {
            void compactNode(nodeId);
          }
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
      if (dialect === "postgres") {
        return (db as unknown as PgMerakDb).transaction(async (pgTx) => {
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
        });
      }

      return db.transaction((tx) => {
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
    },

    getLatestCommittedSeq,

    async getUnprojectedMarkdown(nodeId, collabGeneration, projectedSeq) {
      const latestSeq = await getLatestCommittedSeq(nodeId, collabGeneration);
      if (latestSeq <= projectedSeq) {
        return null;
      }
      const merged = await readMergedBinary(nodeId, collabGeneration);
      if (!merged || merged.latestSeq <= projectedSeq) {
        return null;
      }
      const markdown = projectYjsUpdateToMarkdown(merged.state);
      if (markdown === null) {
        return null;
      }
      return {
        latestSeq: merged.latestSeq,
        markdown,
        updatedBy: merged.lastAuthor,
      };
    },

    compactNode,
    compactPendingNodes,

    async clearNodeState(nodeId, supersededBeforeGeneration) {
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

      pendingCounts.delete(nodeId);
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
  };
}

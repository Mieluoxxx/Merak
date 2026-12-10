import type Database from "better-sqlite3";
import { and, eq } from "drizzle-orm";
import type pg from "pg";
import type { MerakDb } from "../auth/index.js";
import * as schema from "../db/schema.js";
import { env, type DbProvider } from "../env.js";
import type { RevisionBlobRepository } from "./revision-blob.repository.js";
import { encodeFullRevisionBlobAsync } from "./revision-store.js";
import type { RevisionGcRunResult, RevisionGcService } from "./types.js";

const STARTUP_DELAY_MS = 30 * 1000;
const MAX_LEAF_SWEEP_ROUNDS = 10;
const MAX_PROMOTE_BASES_PER_RUN = 64;

export interface RevisionGcServiceDeps {
  db: MerakDb;
  sqlite?: InstanceType<typeof Database> | null;
  pgPool?: pg.Pool | null;
  dialect: DbProvider;
  revisionBlobs: RevisionBlobRepository;
  enabled?: boolean;
  intervalMinutes?: number;
  graceMinutes?: number;
  retentionDays?: number;
  retentionMaxPerNode?: number;
}

export function createRevisionGcService(deps: RevisionGcServiceDeps): RevisionGcService {
  const { db, sqlite, pgPool, dialect, revisionBlobs } = deps;
  const enabled = deps.enabled ?? env.REVISION_GC_ENABLED;
  const intervalMs = Math.max(5, deps.intervalMinutes ?? env.REVISION_GC_INTERVAL_MINUTES) * 60 * 1000;
  const graceMs = Math.max(1, deps.graceMinutes ?? env.REVISION_GC_GRACE_MINUTES) * 60 * 1000;
  const retentionDays = deps.retentionDays ?? env.REVISION_RETENTION_DAYS;
  const retentionMaxPerNode = deps.retentionMaxPerNode ?? env.REVISION_RETENTION_MAX_PER_NODE;

  let running = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;

  async function pruneRevisionsByRetention(cutoffGraceIso: string): Promise<number> {
    if (!retentionDays && !retentionMaxPerNode) {
      return 0;
    }

    let pruned = 0;

    if (retentionDays !== undefined && retentionDays > 0) {
      const retentionCutoffIso = new Date(
        Date.now() - retentionDays * 24 * 60 * 60 * 1000,
      ).toISOString();
      const effectiveCutoff =
        retentionCutoffIso < cutoffGraceIso ? retentionCutoffIso : cutoffGraceIso;

      if (dialect === "sqlite" && sqlite) {
        const res = sqlite
          .prepare(
            `
            DELETE FROM node_revisions
            WHERE is_pinned = 0
              AND COALESCE(updated_at, created_at) < ?
              AND version < (
                SELECT MAX(r2.version) FROM node_revisions r2 WHERE r2.node_id = node_revisions.node_id
              )
            `,
          )
          .run(effectiveCutoff);
        pruned += res.changes;
      } else if (dialect === "postgres" && pgPool) {
        const res = await pgPool.query(
          `
          DELETE FROM node_revisions nr
          WHERE nr.is_pinned = FALSE
            AND COALESCE(nr.updated_at, nr.created_at) < $1
            AND nr.version < (
              SELECT MAX(r2.version) FROM node_revisions r2 WHERE r2.node_id = nr.node_id
            )
          `,
          [effectiveCutoff],
        );
        pruned += res.rowCount ?? 0;
      }
    }

    if (retentionMaxPerNode !== undefined && retentionMaxPerNode >= 10) {
      if (dialect === "sqlite" && sqlite) {
        const res = sqlite
          .prepare(
            `
            DELETE FROM node_revisions
            WHERE id IN (
              SELECT id FROM (
                SELECT
                  id,
                  is_pinned,
                  COALESCE(updated_at, created_at) AS ts,
                  ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY version DESC) AS rn
                FROM node_revisions
              )
              WHERE rn > ? AND is_pinned = 0 AND ts < ?
            )
            `,
          )
          .run(retentionMaxPerNode, cutoffGraceIso);
        pruned += res.changes;
      } else if (dialect === "postgres" && pgPool) {
        const res = await pgPool.query(
          `
          DELETE FROM node_revisions
          WHERE id IN (
            SELECT id FROM (
              SELECT
                id,
                is_pinned,
                COALESCE(updated_at, created_at) AS ts,
                ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY version DESC) AS rn
              FROM node_revisions
            ) ranked
            WHERE rn > $1 AND is_pinned = FALSE AND ts < $2
          )
          `,
          [retentionMaxPerNode, cutoffGraceIso],
        );
        pruned += res.rowCount ?? 0;
      }
    }

    return pruned;
  }

  /**
   * Promotes direct live/dependent children of orphan delta bases into standalone FULL blobs
   * so the unreferenced base blob can be reclaimed by the subsequent Leaf-Sweep pass.
   */
  async function promoteChildrenOfOrphanBases(cutoffGraceIso: string): Promise<number> {
    let orphanBases: string[] = [];

    if (dialect === "sqlite" && sqlite) {
      const rows = sqlite
        .prepare(
          `
          SELECT b.sha256
          FROM revision_blobs b
          WHERE b.last_touched_at < ?
            AND NOT EXISTS (SELECT 1 FROM node_revisions r WHERE r.content_sha256 = b.sha256)
            AND EXISTS (SELECT 1 FROM revision_blobs c WHERE c.delta_base_sha256 = b.sha256)
          LIMIT ?
          `,
        )
        .all(cutoffGraceIso, MAX_PROMOTE_BASES_PER_RUN) as Array<{ sha256: string }>;
      orphanBases = rows.map((r) => r.sha256);
    } else if (dialect === "postgres" && pgPool) {
      const res = await pgPool.query<{ sha256: string }>(
        `
        SELECT b.sha256
        FROM revision_blobs b
        WHERE b.last_touched_at < $1
          AND NOT EXISTS (SELECT 1 FROM node_revisions r WHERE r.content_sha256 = b.sha256)
          AND EXISTS (SELECT 1 FROM revision_blobs c WHERE c.delta_base_sha256 = b.sha256)
        LIMIT $2
        `,
        [cutoffGraceIso, MAX_PROMOTE_BASES_PER_RUN],
      );
      orphanBases = res.rows.map((r) => r.sha256);
    }

    if (orphanBases.length === 0) return 0;

    let promoted = 0;
    for (const baseSha of orphanBases) {
      const children = await db
        .select({ sha256: schema.revisionBlobs.sha256 })
        .from(schema.revisionBlobs)
        .where(eq(schema.revisionBlobs.deltaBaseSha256, baseSha));

      for (const child of children) {
        const content = await revisionBlobs.resolveBlobContent(child.sha256);
        if (content === null) continue;
        const full = await encodeFullRevisionBlobAsync(content);
        await db
          .update(schema.revisionBlobs)
          .set({
            encoding: full.encoding,
            storedBytes: full.storedBytes,
            deltaBaseSha256: null,
            deltaDepth: 0,
            chainStoredBytes: full.storedBytes,
            data: full.data,
          })
          .where(
            and(
              eq(schema.revisionBlobs.sha256, child.sha256),
              eq(schema.revisionBlobs.deltaBaseSha256, baseSha),
            ),
          );
        promoted += 1;
      }
    }

    return promoted;
  }

  /**
   * Iteratively deletes zero-in-degree orphan leaves (not referenced by node_revisions
   * and not referenced as delta_base_sha256 by any other blob) outside the grace window.
   */
  async function runLeafSweep(
    cutoffGraceIso: string,
  ): Promise<{ deletedBlobs: number; reclaimedBytes: number }> {
    let deletedBlobs = 0;
    let reclaimedBytes = 0;

    for (let round = 0; round < MAX_LEAF_SWEEP_ROUNDS; round++) {
      let roundDeleted = 0;
      let roundBytes = 0;

      if (dialect === "sqlite" && sqlite) {
        const victims = sqlite
          .prepare(
            `
            SELECT b.sha256, b.stored_bytes
            FROM revision_blobs b
            WHERE b.last_touched_at < ?
              AND NOT EXISTS (SELECT 1 FROM node_revisions r WHERE r.content_sha256 = b.sha256)
              AND NOT EXISTS (SELECT 1 FROM revision_blobs c WHERE c.delta_base_sha256 = b.sha256)
            LIMIT 500
            `,
          )
          .all(cutoffGraceIso) as Array<{ sha256: string; stored_bytes: number }>;

        if (victims.length === 0) break;

        const delStmt = sqlite.prepare(
          `
          DELETE FROM revision_blobs
          WHERE sha256 = ?
            AND last_touched_at < ?
            AND NOT EXISTS (SELECT 1 FROM node_revisions r WHERE r.content_sha256 = revision_blobs.sha256)
            AND NOT EXISTS (SELECT 1 FROM revision_blobs c WHERE c.delta_base_sha256 = revision_blobs.sha256)
          `,
        );

        const sweepTxn = sqlite.transaction(() => {
          for (const v of victims) {
            const res = delStmt.run(v.sha256, cutoffGraceIso);
            if (res.changes > 0) {
              roundDeleted += res.changes;
              roundBytes += v.stored_bytes;
            }
          }
        });
        sweepTxn();
      } else if (dialect === "postgres" && pgPool) {
        const res = await pgPool.query<{ stored_bytes: number }>(
          `
          WITH victims AS (
            SELECT b.sha256
            FROM revision_blobs b
            WHERE b.last_touched_at < $1
              AND NOT EXISTS (SELECT 1 FROM node_revisions r WHERE r.content_sha256 = b.sha256)
              AND NOT EXISTS (SELECT 1 FROM revision_blobs c WHERE c.delta_base_sha256 = b.sha256)
            LIMIT 500
          )
          DELETE FROM revision_blobs b
          USING victims v
          WHERE b.sha256 = v.sha256
            AND b.last_touched_at < $1
            AND NOT EXISTS (SELECT 1 FROM node_revisions r WHERE r.content_sha256 = b.sha256)
            AND NOT EXISTS (SELECT 1 FROM revision_blobs c WHERE c.delta_base_sha256 = b.sha256)
          RETURNING b.stored_bytes
          `,
          [cutoffGraceIso],
        );
        roundDeleted = res.rowCount ?? 0;
        for (const row of res.rows) {
          roundBytes += Number(row.stored_bytes) || 0;
        }
      } else {
        break;
      }

      deletedBlobs += roundDeleted;
      reclaimedBytes += roundBytes;
      if (roundDeleted === 0) break;
    }

    if (deletedBlobs > 0 && dialect === "sqlite" && sqlite) {
      try {
        sqlite.pragma("incremental_vacuum(64)");
      } catch {
        // Ignore if auto_vacuum mode is not incremental.
      }
    }

    return { deletedBlobs, reclaimedBytes };
  }

  async function executeGcCycle(): Promise<RevisionGcRunResult> {
    const cutoffGraceIso = new Date(Date.now() - graceMs).toISOString();
    const prunedRevisions = await pruneRevisionsByRetention(cutoffGraceIso);
    const promotedBlobs = await promoteChildrenOfOrphanBases(cutoffGraceIso);
    const { deletedBlobs, reclaimedBytes } = await runLeafSweep(cutoffGraceIso);

    if (prunedRevisions > 0 || promotedBlobs > 0 || deletedBlobs > 0) {
      console.log(
        `[merak:revision-gc] prunedRevisions=${prunedRevisions} promotedBlobs=${promotedBlobs} deletedBlobs=${deletedBlobs} reclaimedBytes=${reclaimedBytes}`,
      );
    }

    return {
      prunedRevisions,
      promotedBlobs,
      deletedBlobs,
      reclaimedBytes,
      skippedLocked: false,
    };
  }

  async function runOnce(): Promise<RevisionGcRunResult> {
    if (running) {
      return {
        prunedRevisions: 0,
        promotedBlobs: 0,
        deletedBlobs: 0,
        reclaimedBytes: 0,
        skippedLocked: true,
      };
    }

    running = true;
    try {
      if (dialect === "postgres" && pgPool) {
        const lockClient = await pgPool.connect();
        let locked = false;
        try {
          const lockRes = await lockClient.query<{ locked: boolean }>(
            `SELECT pg_try_advisory_lock(hashtext('merak_revision_gc')) AS locked`,
          );
          locked = Boolean(lockRes.rows[0]?.locked);
          if (!locked) {
            return {
              prunedRevisions: 0,
              promotedBlobs: 0,
              deletedBlobs: 0,
              reclaimedBytes: 0,
              skippedLocked: true,
            };
          }
          return await executeGcCycle();
        } finally {
          if (locked) {
            await lockClient
              .query(`SELECT pg_advisory_unlock(hashtext('merak_revision_gc'))`)
              .catch(() => {});
          }
          lockClient.release();
        }
      }

      return await executeGcCycle();
    } catch (err) {
      console.error("[merak:revision-gc] GC cycle failed:", err);
      return {
        prunedRevisions: 0,
        promotedBlobs: 0,
        deletedBlobs: 0,
        reclaimedBytes: 0,
        skippedLocked: false,
      };
    } finally {
      running = false;
    }
  }

  function startScheduler(): void {
    if (!enabled) return;
    if (startupTimer || intervalTimer) return;

    startupTimer = setTimeout(() => {
      startupTimer = null;
      void runOnce();
    }, STARTUP_DELAY_MS);
    startupTimer.unref?.();

    intervalTimer = setInterval(() => {
      void runOnce();
    }, intervalMs);
    intervalTimer.unref?.();
  }

  function stopScheduler(): void {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (intervalTimer) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
  }

  return {
    runOnce,
    startScheduler,
    stopScheduler,
  };
}

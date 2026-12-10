import type Database from "better-sqlite3";
import { and, eq, lt } from "drizzle-orm";
import type pg from "pg";
import type { MerakDb } from "../auth/index.js";
import * as schema from "../db/schema.js";
import type { DbProvider } from "../env.js";
import {
  DELTA_MAX_COMBINED_BYTES,
  DELTA_MAX_DEPTH,
  type DeltaBaseCandidate,
  type DeltaRootCandidate,
  type RevisionBlobEncoding,
  RevisionBlobLruCache,
  type RevisionContentHash,
  decodeRevisionBlobAsync,
  encodeFullRevisionBlobAsync,
  encodeRevisionBlobWithDeltaAsync,
  getRevisionCodecCapability,
  hashRevisionContent,
} from "./revision-store.js";

const TOUCH_THROTTLE_MS = 15 * 60 * 1000;
const MAX_CTE_HOPS = 16;

export interface StoredBlobSummary {
  sha256: string;
  encoding: RevisionBlobEncoding;
  rawBytes: number;
  storedBytes: number;
  deltaBaseSha256: string | null;
  deltaDepth: number;
  chainStoredBytes: number;
}

interface RawChainRow {
  sha256: string;
  encoding: string;
  raw_bytes: number;
  stored_bytes: number;
  delta_base_sha256: string | null;
  delta_depth: number;
  chain_stored_bytes: number;
  data: Buffer | Uint8Array;
  hop?: number;
}

export interface RevisionBlobRepository {
  resolveBlobContent(sha256: string): Promise<string | null>;
  storeBlob(
    content: string,
    opts?: {
      prehashed?: RevisionContentHash;
      candidateBaseSha256?: string | null;
    },
  ): Promise<StoredBlobSummary>;
  touchBlob(sha256: string, nowIso?: string): Promise<void>;
  clearCache(): void;
}

export interface RevisionBlobRepositoryDeps {
  db: MerakDb;
  sqlite?: InstanceType<typeof Database> | null;
  pgPool?: pg.Pool | null;
  dialect: DbProvider;
}

function isForeignKeyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; message?: string };
  if (e.code === "SQLITE_CONSTRAINT_FOREIGNKEY" || e.code === "23503") {
    return true;
  }
  const msg = typeof e.message === "string" ? e.message : "";
  return /foreign key/i.test(msg);
}

function normalizeBuffer(data: Buffer | Uint8Array | string): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === "string") {
    if (data.startsWith("\\x")) {
      return Buffer.from(data.slice(2), "hex");
    }
    return Buffer.from(data, "utf8");
  }
  return Buffer.from(data);
}

export function createRevisionBlobRepository(
  deps: RevisionBlobRepositoryDeps,
): RevisionBlobRepository {
  const { db, sqlite, pgPool, dialect } = deps;
  const cache = new RevisionBlobLruCache();

  async function fetchChainRows(targetSha256: string): Promise<RawChainRow[]> {
    if (dialect === "sqlite" && sqlite) {
      const stmt = sqlite.prepare(`
        WITH RECURSIVE chain(sha256, encoding, raw_bytes, stored_bytes, delta_base_sha256, delta_depth, chain_stored_bytes, data, hop) AS (
          SELECT sha256, encoding, raw_bytes, stored_bytes, delta_base_sha256, delta_depth, chain_stored_bytes, data, 0
          FROM revision_blobs
          WHERE sha256 = ?
          UNION ALL
          SELECT b.sha256, b.encoding, b.raw_bytes, b.stored_bytes, b.delta_base_sha256, b.delta_depth, b.chain_stored_bytes, b.data, c.hop + 1
          FROM revision_blobs b
          JOIN chain c ON b.sha256 = c.delta_base_sha256
          WHERE c.delta_base_sha256 IS NOT NULL AND c.hop < ${MAX_CTE_HOPS}
        )
        SELECT sha256, encoding, raw_bytes, stored_bytes, delta_base_sha256, delta_depth, chain_stored_bytes, data, hop
        FROM chain
        ORDER BY hop DESC
      `);
      return stmt.all(targetSha256) as RawChainRow[];
    }

    if (dialect === "postgres" && pgPool) {
      const res = await pgPool.query<RawChainRow>(
        `
        WITH RECURSIVE chain AS (
          SELECT sha256, encoding, raw_bytes, stored_bytes, delta_base_sha256, delta_depth, chain_stored_bytes, data, 0 AS hop
          FROM revision_blobs
          WHERE sha256 = $1
          UNION ALL
          SELECT b.sha256, b.encoding, b.raw_bytes, b.stored_bytes, b.delta_base_sha256, b.delta_depth, b.chain_stored_bytes, b.data, c.hop + 1
          FROM revision_blobs b
          JOIN chain c ON b.sha256 = c.delta_base_sha256
          WHERE c.delta_base_sha256 IS NOT NULL AND c.hop < ${MAX_CTE_HOPS}
        )
        SELECT sha256, encoding, raw_bytes, stored_bytes, delta_base_sha256, delta_depth, chain_stored_bytes, data, hop
        FROM chain
        ORDER BY hop DESC
        `,
        [targetSha256],
      );
      return res.rows;
    }

    // Fallback: bounded Drizzle loop (<= MAX_CTE_HOPS)
    type RevisionBlobRow = typeof schema.revisionBlobs.$inferSelect;
    const collected: RawChainRow[] = [];
    const seen = new Set<string>();
    let cursor: string | null = targetSha256;
    for (let hop = 0; hop <= MAX_CTE_HOPS && cursor; hop++) {
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const rows: RevisionBlobRow[] = await db
        .select()
        .from(schema.revisionBlobs)
        .where(eq(schema.revisionBlobs.sha256, cursor))
        .limit(1);
      const row = rows[0];
      if (!row) break;
      collected.push({
        sha256: row.sha256,
        encoding: row.encoding,
        raw_bytes: row.rawBytes,
        stored_bytes: row.storedBytes,
        delta_base_sha256: row.deltaBaseSha256,
        delta_depth: row.deltaDepth,
        chain_stored_bytes: row.chainStoredBytes,
        data: row.data,
        hop,
      });
      cursor = row.deltaBaseSha256;
    }
    return collected.reverse();
  }

  async function resolveBlobContent(sha256: string): Promise<string | null> {
    const cached = cache.get(sha256);
    if (cached !== undefined) {
      return cached;
    }

    // Fast path: single-row lookup avoids recursive CTE for non-delta rows and LRU base hits.
    const singleRows = await db
      .select()
      .from(schema.revisionBlobs)
      .where(eq(schema.revisionBlobs.sha256, sha256))
      .limit(1);
    const single = singleRows[0];
    if (!single) return null;

    if (single.encoding !== "zstd_delta") {
      const text = await decodeRevisionBlobAsync({
        encoding: single.encoding,
        data: normalizeBuffer(single.data),
      });
      cache.set(sha256, text);
      return text;
    }

    if (single.deltaBaseSha256) {
      const cachedBase = cache.get(single.deltaBaseSha256);
      if (cachedBase !== undefined) {
        const text = await decodeRevisionBlobAsync(
          { encoding: single.encoding, data: normalizeBuffer(single.data) },
          cachedBase,
        );
        cache.set(sha256, text);
        return text;
      }
    }

    // Cache miss on base: fetch full delta chain in 1 DB round trip via bounded recursive CTE.
    const chain = await fetchChainRows(sha256);
    if (chain.length === 0) return null;

    const decodedBySha = new Map<string, string>();
    for (const row of chain) {
      const existing = decodedBySha.get(row.sha256) ?? cache.get(row.sha256);
      if (existing !== undefined) {
        decodedBySha.set(row.sha256, existing);
        continue;
      }

      if (row.encoding === "zstd_delta") {
        const baseSha = row.delta_base_sha256;
        const baseText = baseSha ? (decodedBySha.get(baseSha) ?? cache.get(baseSha)) : undefined;
        if (baseText === undefined) {
          throw new Error(
            `Broken delta chain while decoding revision blob ${sha256} (missing base ${String(baseSha)})`,
          );
        }
        const text = await decodeRevisionBlobAsync(
          { encoding: row.encoding, data: normalizeBuffer(row.data) },
          baseText,
        );
        decodedBySha.set(row.sha256, text);
        cache.set(row.sha256, text);
      } else {
        const text = await decodeRevisionBlobAsync({
          encoding: row.encoding,
          data: normalizeBuffer(row.data),
        });
        decodedBySha.set(row.sha256, text);
        cache.set(row.sha256, text);
      }
    }

    return decodedBySha.get(sha256) ?? null;
  }

  async function resolveChainRoot(sha256: string): Promise<DeltaRootCandidate | null> {
    const chain = await fetchChainRows(sha256);
    const rootRow = chain[0];
    if (!rootRow || rootRow.encoding === "zstd_delta") return null;
    const cached = cache.get(rootRow.sha256);
    if (cached !== undefined) {
      return {
        sha256: rootRow.sha256,
        content: cached,
        storedBytes: rootRow.stored_bytes,
      };
    }
    const content = await decodeRevisionBlobAsync({
      encoding: rootRow.encoding,
      data: normalizeBuffer(rootRow.data),
    });
    cache.set(rootRow.sha256, content);
    return {
      sha256: rootRow.sha256,
      content,
      storedBytes: rootRow.stored_bytes,
    };
  }

  async function touchBlob(sha256: string, nowIso = new Date().toISOString()): Promise<void> {
    const throttleCutoff = new Date(Date.now() - TOUCH_THROTTLE_MS).toISOString();
    await db
      .update(schema.revisionBlobs)
      .set({ lastTouchedAt: nowIso })
      .where(
        and(
          eq(schema.revisionBlobs.sha256, sha256),
          lt(schema.revisionBlobs.lastTouchedAt, throttleCutoff),
        ),
      );
  }

  async function insertBlobRow(
    encoded: {
      sha256: string;
      encoding: RevisionBlobEncoding;
      rawBytes: number;
      storedBytes: number;
      deltaBaseSha256: string | null;
      deltaDepth: number;
      chainStoredBytes: number;
      data: Buffer;
    },
    nowIso: string,
  ): Promise<void> {
    await db
      .insert(schema.revisionBlobs)
      .values({
        sha256: encoded.sha256,
        encoding: encoded.encoding,
        rawBytes: encoded.rawBytes,
        storedBytes: encoded.storedBytes,
        deltaBaseSha256: encoded.deltaBaseSha256,
        deltaDepth: encoded.deltaDepth,
        chainStoredBytes: encoded.chainStoredBytes,
        data: encoded.data,
        createdAt: nowIso,
        lastTouchedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: schema.revisionBlobs.sha256,
        set: { lastTouchedAt: nowIso },
      });
  }

  async function storeBlob(
    content: string,
    opts?: {
      prehashed?: RevisionContentHash;
      candidateBaseSha256?: string | null;
    },
  ): Promise<StoredBlobSummary> {
    const prehashed = opts?.prehashed ?? hashRevisionContent(content);
    const nowIso = new Date().toISOString();

    // Fast path: if this exact content already exists in CAS, touch it and skip compression/delta.
    // Also prevents logical cycles (e.g. v1(A) -> v2(B) -> v3(A)).
    const existingRows = await db
      .select({
        sha256: schema.revisionBlobs.sha256,
        encoding: schema.revisionBlobs.encoding,
        rawBytes: schema.revisionBlobs.rawBytes,
        storedBytes: schema.revisionBlobs.storedBytes,
        deltaBaseSha256: schema.revisionBlobs.deltaBaseSha256,
        deltaDepth: schema.revisionBlobs.deltaDepth,
        chainStoredBytes: schema.revisionBlobs.chainStoredBytes,
        lastTouchedAt: schema.revisionBlobs.lastTouchedAt,
      })
      .from(schema.revisionBlobs)
      .where(eq(schema.revisionBlobs.sha256, prehashed.sha256))
      .limit(1);

    const existing = existingRows[0];
    if (existing) {
      const throttleCutoff = new Date(Date.now() - TOUCH_THROTTLE_MS).toISOString();
      if (!existing.lastTouchedAt || existing.lastTouchedAt < throttleCutoff) {
        await db
          .update(schema.revisionBlobs)
          .set({ lastTouchedAt: nowIso })
          .where(eq(schema.revisionBlobs.sha256, existing.sha256));
      }
      cache.set(existing.sha256, content);
      return {
        sha256: existing.sha256,
        encoding: existing.encoding as RevisionBlobEncoding,
        rawBytes: existing.rawBytes,
        storedBytes: existing.storedBytes,
        deltaBaseSha256: existing.deltaBaseSha256,
        deltaDepth: existing.deltaDepth,
        chainStoredBytes: existing.chainStoredBytes || existing.storedBytes,
      };
    }

    let baseCandidate: DeltaBaseCandidate | null = null;
    let rootCandidate: DeltaRootCandidate | null = null;
    const candidateSha = opts?.candidateBaseSha256 ?? null;

    if (
      candidateSha &&
      candidateSha !== prehashed.sha256 &&
      getRevisionCodecCapability() === "zstd_delta" &&
      prehashed.rawBuf.byteLength < DELTA_MAX_COMBINED_BYTES
    ) {
      const baseMetaRows = await db
        .select({
          sha256: schema.revisionBlobs.sha256,
          rawBytes: schema.revisionBlobs.rawBytes,
          storedBytes: schema.revisionBlobs.storedBytes,
          deltaDepth: schema.revisionBlobs.deltaDepth,
          chainStoredBytes: schema.revisionBlobs.chainStoredBytes,
        })
        .from(schema.revisionBlobs)
        .where(eq(schema.revisionBlobs.sha256, candidateSha))
        .limit(1);
      const baseMeta = baseMetaRows[0];

      if (baseMeta && baseMeta.rawBytes + prehashed.rawBuf.byteLength <= DELTA_MAX_COMBINED_BYTES) {
        const baseContent = await resolveBlobContent(baseMeta.sha256);
        if (baseContent !== null) {
          const chainStoredBytes = baseMeta.chainStoredBytes || baseMeta.storedBytes;
          baseCandidate = {
            sha256: baseMeta.sha256,
            content: baseContent,
            deltaDepth: baseMeta.deltaDepth,
            chainStoredBytes,
          };

          // Load depth-0 chain root only when depth cap or stored-byte budget may trigger Root Rebase.
          if (baseMeta.deltaDepth >= DELTA_MAX_DEPTH || chainStoredBytes >= prehashed.rawBuf.byteLength) {
            rootCandidate = await resolveChainRoot(baseMeta.sha256);
          }
        }
      }
    }

    let encoded = await encodeRevisionBlobWithDeltaAsync(content, {
      prehashed,
      base: baseCandidate,
      root: rootCandidate,
    });

    if (encoded.deltaBaseSha256) {
      await touchBlob(encoded.deltaBaseSha256, nowIso);
    }

    try {
      await insertBlobRow(encoded, nowIso);
    } catch (err) {
      if (encoded.encoding === "zstd_delta" && isForeignKeyError(err)) {
        // Concurrent GC edge case: base was swept right before insert; fall back cleanly to FULL.
        encoded = await encodeFullRevisionBlobAsync(content, prehashed);
        await insertBlobRow(encoded, nowIso);
      } else {
        throw err;
      }
    }

    cache.set(encoded.sha256, content);
    return {
      sha256: encoded.sha256,
      encoding: encoded.encoding,
      rawBytes: encoded.rawBytes,
      storedBytes: encoded.storedBytes,
      deltaBaseSha256: encoded.deltaBaseSha256,
      deltaDepth: encoded.deltaDepth,
      chainStoredBytes: encoded.chainStoredBytes,
    };
  }

  return {
    resolveBlobContent,
    storeBlob,
    touchBlob,
    clearCache() {
      cache.clear();
    },
  };
}

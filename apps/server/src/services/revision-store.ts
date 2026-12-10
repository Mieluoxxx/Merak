import { createHash } from "node:crypto";
import { promisify } from "node:util";
import * as zlib from "node:zlib";

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

type ZstdOptions = {
  params?: Record<number, number>;
  dictionary?: Buffer | Uint8Array;
};

type ZstdFn = (
  buf: Buffer | Uint8Array,
  options: ZstdOptions,
  cb: (err: Error | null, res: Buffer) => void,
) => void;

type ZstdSyncFn = (buf: Buffer | Uint8Array, options?: ZstdOptions) => Buffer;

const rawZstdCompress = (zlib as unknown as { zstdCompress?: ZstdFn }).zstdCompress;
const rawZstdDecompress = (zlib as unknown as { zstdDecompress?: ZstdFn }).zstdDecompress;
const rawZstdCompressSync = (zlib as unknown as { zstdCompressSync?: ZstdSyncFn }).zstdCompressSync;
const rawZstdDecompressSync = (zlib as unknown as { zstdDecompressSync?: ZstdSyncFn })
  .zstdDecompressSync;

const ZSTD_C_COMPRESSION_LEVEL =
  (zlib.constants as unknown as { ZSTD_c_compressionLevel?: number }).ZSTD_c_compressionLevel ?? 100;

function zstdCompressAsync(buf: Buffer, options: ZstdOptions): Promise<Buffer> {
  if (!rawZstdCompress) {
    return Promise.reject(new Error("Zstandard compression is unavailable in this Node.js runtime"));
  }
  return new Promise((resolve, reject) => {
    rawZstdCompress(buf, options, (err, res) => {
      if (err) reject(err);
      else resolve(res);
    });
  });
}

function zstdDecompressAsync(buf: Buffer, options: ZstdOptions = {}): Promise<Buffer> {
  if (!rawZstdDecompress) {
    return Promise.reject(
      new Error(
        "Zstandard decompression requires Node.js >= 22.19 / 24.6; please upgrade your runtime.",
      ),
    );
  }
  return new Promise((resolve, reject) => {
    rawZstdDecompress(buf, options, (err, res) => {
      if (err) reject(err);
      else resolve(res);
    });
  });
}

export type RevisionBlobEncoding = "utf8" | "gzip" | "zstd" | "zstd_delta";
export type RevisionCodecCapability = "zstd_delta" | "zstd" | "gzip";

export interface EncodedRevisionBlob {
  sha256: string;
  encoding: RevisionBlobEncoding;
  rawBytes: number;
  storedBytes: number;
  deltaBaseSha256: string | null;
  deltaDepth: number;
  chainStoredBytes: number;
  data: Buffer;
}

export interface RevisionContentHash {
  sha256: string;
  rawBuf: Buffer;
}

export interface DeltaBaseCandidate {
  sha256: string;
  content: string;
  deltaDepth: number;
  chainStoredBytes: number;
}

export interface DeltaRootCandidate {
  sha256: string;
  content: string;
  storedBytes: number;
}

export const COMPRESS_MIN_BYTES = 256;
export const GZIP_MIN_BYTES = 512;
export const DELTA_MAX_COMBINED_BYTES = 1024 * 1024; // 1 MiB combined base + target
export const DELTA_MAX_DEPTH = 8;
export const ADJACENT_DELTA_MAX_RATIO = 0.85;
export const ADJACENT_DELTA_MIN_SAVINGS_BYTES = 128;
export const REBASED_DELTA_MAX_RATIO = 0.5;
export const ZSTD_LEVEL = 3;

let cachedCapability: RevisionCodecCapability | null = null;

/**
 * 1ms runtime self-test probe: verifies both Zstd support and raw-dictionary prefix delta
 * compatibility (dictionary frame must fail to decode without dictionary and round-trip with it).
 */
export function getRevisionCodecCapability(): RevisionCodecCapability {
  if (cachedCapability) return cachedCapability;

  if (!rawZstdCompress || !rawZstdDecompress || !rawZstdCompressSync || !rawZstdDecompressSync) {
    cachedCapability = "gzip";
    return cachedCapability;
  }

  try {
    const base = Buffer.from("Merak revision zstd dictionary probe ".repeat(40), "utf8");
    const target = Buffer.from(
      `${"Merak revision zstd dictionary probe ".repeat(39)}updated tail`,
      "utf8",
    );
    const plain = rawZstdCompressSync(target, {
      params: { [ZSTD_C_COMPRESSION_LEVEL]: ZSTD_LEVEL },
    });
    const plainDecoded = rawZstdDecompressSync(plain);
    if (!plainDecoded.equals(target)) {
      cachedCapability = "gzip";
      return cachedCapability;
    }

    const delta = rawZstdCompressSync(target, {
      dictionary: base,
      params: { [ZSTD_C_COMPRESSION_LEVEL]: ZSTD_LEVEL },
    });
    let failedWithoutDict = false;
    try {
      rawZstdDecompressSync(delta);
    } catch {
      failedWithoutDict = true;
    }
    const deltaDecoded = rawZstdDecompressSync(delta, { dictionary: base });
    if (failedWithoutDict && deltaDecoded.equals(target) && delta.byteLength < plain.byteLength) {
      cachedCapability = "zstd_delta";
      return cachedCapability;
    }
    cachedCapability = "zstd";
    return cachedCapability;
  } catch {
    cachedCapability = "gzip";
    return cachedCapability;
  }
}

export function hashRevisionContent(content: string): RevisionContentHash {
  const rawBuf = Buffer.from(content, "utf8");
  const sha256 = createHash("sha256").update(rawBuf).digest("hex");
  return { sha256, rawBuf };
}

/**
 * Synchronous encoder kept for legacy one-time SQLite CAS startup migration.
 */
export function encodeRevisionBlob(content: string): EncodedRevisionBlob {
  const { sha256, rawBuf } = hashRevisionContent(content);

  if (rawBuf.byteLength >= GZIP_MIN_BYTES) {
    const compressed = zlib.gzipSync(rawBuf, { level: 4 });
    if (compressed.byteLength < rawBuf.byteLength) {
      return {
        sha256,
        encoding: "gzip",
        rawBytes: rawBuf.byteLength,
        storedBytes: compressed.byteLength,
        deltaBaseSha256: null,
        deltaDepth: 0,
        chainStoredBytes: compressed.byteLength,
        data: compressed,
      };
    }
  }

  return {
    sha256,
    encoding: "utf8",
    rawBytes: rawBuf.byteLength,
    storedBytes: rawBuf.byteLength,
    deltaBaseSha256: null,
    deltaDepth: 0,
    chainStoredBytes: rawBuf.byteLength,
    data: rawBuf,
  };
}

export async function encodeFullRevisionBlobAsync(
  content: string,
  prehashed?: RevisionContentHash,
): Promise<EncodedRevisionBlob> {
  const { sha256, rawBuf } = prehashed ?? hashRevisionContent(content);
  const capability = getRevisionCodecCapability();

  if (capability !== "gzip" && rawBuf.byteLength >= COMPRESS_MIN_BYTES) {
    const compressed = await zstdCompressAsync(rawBuf, {
      params: { [ZSTD_C_COMPRESSION_LEVEL]: ZSTD_LEVEL },
    });
    if (compressed.byteLength < rawBuf.byteLength) {
      return {
        sha256,
        encoding: "zstd",
        rawBytes: rawBuf.byteLength,
        storedBytes: compressed.byteLength,
        deltaBaseSha256: null,
        deltaDepth: 0,
        chainStoredBytes: compressed.byteLength,
        data: compressed,
      };
    }
  } else if (rawBuf.byteLength >= GZIP_MIN_BYTES) {
    const compressed = await gzipAsync(rawBuf, { level: 4 });
    if (compressed.byteLength < rawBuf.byteLength) {
      return {
        sha256,
        encoding: "gzip",
        rawBytes: rawBuf.byteLength,
        storedBytes: compressed.byteLength,
        deltaBaseSha256: null,
        deltaDepth: 0,
        chainStoredBytes: compressed.byteLength,
        data: compressed,
      };
    }
  }

  return {
    sha256,
    encoding: "utf8",
    rawBytes: rawBuf.byteLength,
    storedBytes: rawBuf.byteLength,
    deltaBaseSha256: null,
    deltaDepth: 0,
    chainStoredBytes: rawBuf.byteLength,
    data: rawBuf,
  };
}

/**
 * Encodes content using Zstd Prefix Delta against `base` (with bounded depth = 8,
 * chain stored-byte budget <= 2x FULL, and Root Rebase 50% payoff gate) or falls back to FULL.
 */
export async function encodeRevisionBlobWithDeltaAsync(
  content: string,
  opts?: {
    prehashed?: RevisionContentHash;
    base?: DeltaBaseCandidate | null;
    root?: DeltaRootCandidate | null;
  },
): Promise<EncodedRevisionBlob> {
  const prehashed = opts?.prehashed ?? hashRevisionContent(content);
  const full = await encodeFullRevisionBlobAsync(content, prehashed);

  if (getRevisionCodecCapability() !== "zstd_delta") {
    return full;
  }
  if (prehashed.rawBuf.byteLength < COMPRESS_MIN_BYTES) {
    return full;
  }

  const base = opts?.base ?? null;
  if (!base || base.sha256 === prehashed.sha256) {
    return full;
  }

  const maxChainBudget = full.storedBytes * 2;
  const baseBuf = Buffer.from(base.content, "utf8");
  const canTryAdjacent =
    base.deltaDepth < DELTA_MAX_DEPTH &&
    base.chainStoredBytes < maxChainBudget &&
    baseBuf.byteLength > 0 &&
    baseBuf.byteLength + prehashed.rawBuf.byteLength <= DELTA_MAX_COMBINED_BYTES;

  if (canTryAdjacent) {
    const deltaBuf = await zstdCompressAsync(prehashed.rawBuf, {
      dictionary: baseBuf,
      params: { [ZSTD_C_COMPRESSION_LEVEL]: ZSTD_LEVEL },
    });
    const nextChainBytes = base.chainStoredBytes + deltaBuf.byteLength;
    const savesEnough =
      deltaBuf.byteLength <= full.storedBytes * ADJACENT_DELTA_MAX_RATIO &&
      full.storedBytes - deltaBuf.byteLength >= ADJACENT_DELTA_MIN_SAVINGS_BYTES &&
      nextChainBytes <= maxChainBudget;

    if (savesEnough) {
      return {
        sha256: prehashed.sha256,
        encoding: "zstd_delta",
        rawBytes: prehashed.rawBuf.byteLength,
        storedBytes: deltaBuf.byteLength,
        deltaBaseSha256: base.sha256,
        deltaDepth: base.deltaDepth + 1,
        chainStoredBytes: nextChainBytes,
        data: deltaBuf,
      };
    }
    return full;
  }

  // Chain depth or stored-byte budget reached: attempt Root Rebase against depth-0 anchor
  // with the stricter 50% payoff gate (LayerFS/OVNFS rule).
  const root = opts?.root ?? null;
  if (root && root.sha256 !== prehashed.sha256 && root.sha256 !== base.sha256) {
    const rootBuf = Buffer.from(root.content, "utf8");
    if (
      rootBuf.byteLength > 0 &&
      rootBuf.byteLength + prehashed.rawBuf.byteLength <= DELTA_MAX_COMBINED_BYTES
    ) {
      const rebasedBuf = await zstdCompressAsync(prehashed.rawBuf, {
        dictionary: rootBuf,
        params: { [ZSTD_C_COMPRESSION_LEVEL]: ZSTD_LEVEL },
      });
      const nextChainBytes = root.storedBytes + rebasedBuf.byteLength;
      if (
        rebasedBuf.byteLength <= full.storedBytes * REBASED_DELTA_MAX_RATIO &&
        nextChainBytes <= maxChainBudget
      ) {
        return {
          sha256: prehashed.sha256,
          encoding: "zstd_delta",
          rawBytes: prehashed.rawBuf.byteLength,
          storedBytes: rebasedBuf.byteLength,
          deltaBaseSha256: root.sha256,
          deltaDepth: 1,
          chainStoredBytes: nextChainBytes,
          data: rebasedBuf,
        };
      }
    }
  }

  return full;
}

/**
 * Legacy helper kept for compatibility; prefers async Zstd FULL encoding.
 */
export async function encodeRevisionBlobAsync(
  content: string,
  prehashed?: RevisionContentHash,
): Promise<EncodedRevisionBlob> {
  return encodeFullRevisionBlobAsync(content, prehashed);
}

export async function decodeRevisionBlobAsync(
  row: {
    encoding: string;
    data: Buffer | Uint8Array;
  },
  baseContent?: string | Buffer,
): Promise<string> {
  const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
  if (row.encoding === "gzip") {
    return (await gunzipAsync(buf)).toString("utf8");
  }
  if (row.encoding === "zstd") {
    return (await zstdDecompressAsync(buf)).toString("utf8");
  }
  if (row.encoding === "zstd_delta") {
    if (baseContent === undefined) {
      throw new Error("Cannot decode zstd_delta revision blob without its base content");
    }
    const dict = Buffer.isBuffer(baseContent) ? baseContent : Buffer.from(baseContent, "utf8");
    return (await zstdDecompressAsync(buf, { dictionary: dict })).toString("utf8");
  }
  return buf.toString("utf8");
}

export function decodeRevisionBlob(row: {
  encoding: string;
  data: Buffer | Uint8Array;
}): string {
  const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
  if (row.encoding === "gzip") {
    return zlib.gunzipSync(buf).toString("utf8");
  }
  if (row.encoding === "zstd") {
    if (!rawZstdDecompressSync) {
      throw new Error("Zstandard decompression requires Node.js >= 22.19 / 24.6");
    }
    return rawZstdDecompressSync(buf).toString("utf8");
  }
  return buf.toString("utf8");
}

const DEFAULT_LRU_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB
const DEFAULT_LRU_MAX_ENTRY_BYTES = 2 * 1024 * 1024; // Skip entries > 2 MiB

/**
 * Byte-budgeted plaintext LRU cache keyed by immutable content sha256.
 * Safe across multi-instance deployments because CAS plaintext is mathematically immutable.
 */
export class RevisionBlobLruCache {
  private readonly maxBytes: number;
  private readonly maxEntryBytes: number;
  private readonly map = new Map<string, { content: string; bytes: number }>();
  private totalBytes = 0;

  constructor(maxBytes = DEFAULT_LRU_MAX_BYTES, maxEntryBytes = DEFAULT_LRU_MAX_ENTRY_BYTES) {
    this.maxBytes = maxBytes;
    this.maxEntryBytes = maxEntryBytes;
  }

  get(sha256: string): string | undefined {
    const entry = this.map.get(sha256);
    if (!entry) return undefined;
    this.map.delete(sha256);
    this.map.set(sha256, entry);
    return entry.content;
  }

  set(sha256: string, content: string): void {
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > this.maxEntryBytes) return;

    const existing = this.map.get(sha256);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.map.delete(sha256);
    }

    this.map.set(sha256, { content, bytes });
    this.totalBytes += bytes;

    while (this.totalBytes > this.maxBytes && this.map.size > 0) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldest) {
        this.totalBytes = Math.max(0, this.totalBytes - oldest.bytes);
      }
    }
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }
}

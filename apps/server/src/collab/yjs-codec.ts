import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import * as Y from "yjs";

// Stateless Yjs V1/V2 binary codec boundary.
// Supports optional native Rust acceleration (@merak/native-collab) with pure-JS fallback.

export const MAX_YJS_UPDATE_BYTES = 16 * 1024 * 1024; // 16 MiB to cover large initial document seeds above 5-8 MiB REST limits
export const MAX_YJS_STATE_VECTOR_BYTES = 256 * 1024; // 256 KiB

// 4-byte magic prefix marking Yjs V2 + zstd compressed snapshot blobs stored in node_yjs_snapshots.state.
const SNAPSHOT_ZSTD_V2_MAGIC = Buffer.from([0x4d, 0x4b, 0x5a, 0x32]); // "MKZ2"
const ZSTD_COMPRESS_MIN_BYTES = 256;

export interface NativeCollabAddon {
  validateUpdateV1(update: Buffer): boolean;
  mergeUpdatesV1(updates: Buffer[]): Buffer;
  encodeStateVectorFromUpdateV1(update: Buffer): Buffer;
  diffUpdateV1(update: Buffer, stateVector: Buffer): Buffer;
  compactSnapshotV1(updates: Buffer[]): { state: Buffer; stateVector: Buffer };
  compactSnapshotV2(updates: Buffer[]): { stateV2: Buffer; stateVector: Buffer };
  compactSnapshotV2Mixed?(
    baseV2: Buffer | null,
    updatesV1: Buffer[],
  ): { stateV2: Buffer; stateVector: Buffer };
  projectYjsUpdateToMarkdown(update: Buffer): string | null;
  projectYjsUpdateV2ToMarkdown?(updateV2: Buffer): string | null;
}

let nativeAddon: NativeCollabAddon | null = null;

export function registerNativeCollabAddon(addon: NativeCollabAddon | null): void {
  nativeAddon = addon;
}

export function getNativeCollabAddon(): NativeCollabAddon | null {
  return nativeAddon;
}

function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function toUint8Array(buf: Buffer | Uint8Array): Uint8Array {
  return buf instanceof Uint8Array && !(buf instanceof Buffer)
    ? buf
    : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export function isZstdV2Snapshot(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength > 4 &&
    bytes[0] === SNAPSHOT_ZSTD_V2_MAGIC[0] &&
    bytes[1] === SNAPSHOT_ZSTD_V2_MAGIC[1] &&
    bytes[2] === SNAPSHOT_ZSTD_V2_MAGIC[2] &&
    bytes[3] === SNAPSHOT_ZSTD_V2_MAGIC[3]
  );
}

export function encodeStoredSnapshotFromDoc(doc: Y.Doc): {
  stored: Buffer;
  stateVector: Uint8Array;
} {
  const stateVector = Y.encodeStateVector(doc);
  const v2 = Y.encodeStateAsUpdateV2(doc);
  if (v2.byteLength >= ZSTD_COMPRESS_MIN_BYTES) {
    const compressed = zstdCompressSync(toBuffer(v2));
    if (compressed.byteLength + 4 < v2.byteLength) {
      return {
        stored: Buffer.concat([SNAPSHOT_ZSTD_V2_MAGIC, compressed]),
        stateVector,
      };
    }
  }
  return {
    stored: Buffer.from(Y.encodeStateAsUpdate(doc)),
    stateVector,
  };
}

export function encodeStoredSnapshotFromV2(stateV2: Uint8Array): Buffer {
  const compressed = zstdCompressSync(toBuffer(stateV2));
  return Buffer.concat([SNAPSHOT_ZSTD_V2_MAGIC, compressed]);
}

export function applyStoredSnapshotToDoc(doc: Y.Doc, stored: Uint8Array): void {
  if (isZstdV2Snapshot(stored)) {
    const v2 = toUint8Array(zstdDecompressSync(toBuffer(stored.subarray(4))));
    Y.applyUpdateV2(doc, v2);
    return;
  }
  Y.applyUpdate(doc, stored);
}

export function decodeStoredSnapshotToV1(stored: Uint8Array): Uint8Array {
  if (isZstdV2Snapshot(stored)) {
    const v2 = toUint8Array(zstdDecompressSync(toBuffer(stored.subarray(4))));
    return Y.convertUpdateFormatV2ToV1(v2);
  }
  return stored;
}

export function encodeBytesBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

export function decodeBase64Bytes(encoded: string, maxBytes: number): Uint8Array | null {
  if (!encoded || encoded.length > Math.ceil((maxBytes * 4) / 3) + 8) {
    return null;
  }
  try {
    const buf = Buffer.from(encoded, "base64");
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
      return null;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

export function validateUpdateV1(update: Uint8Array): boolean {
  if (update.byteLength === 0 || update.byteLength > MAX_YJS_UPDATE_BYTES) {
    return false;
  }
  if (nativeAddon) {
    return nativeAddon.validateUpdateV1(toBuffer(update));
  }
  try {
    Y.decodeUpdate(update);
    return true;
  } catch {
    return false;
  }
}

export function mergeUpdatesV1(updates: readonly Uint8Array[]): Uint8Array {
  if (updates.length === 0) {
    return new Uint8Array([0, 0]);
  }
  if (updates.length === 1) {
    return updates[0]!;
  }
  if (nativeAddon) {
    return toUint8Array(nativeAddon.mergeUpdatesV1(updates.map(toBuffer)));
  }
  // Avoid O(N^2) Y.mergeUpdates on large lists by applying directly into a temporary Y.Doc.
  if (updates.length > 64) {
    const doc = new Y.Doc({ gc: false });
    try {
      for (let i = 0; i < updates.length; i += 1) {
        Y.applyUpdate(doc, updates[i]!);
      }
      return Y.encodeStateAsUpdate(doc);
    } finally {
      doc.destroy();
    }
  }
  return Y.mergeUpdates([...updates]);
}

export function encodeStateVectorFromUpdateV1(update: Uint8Array): Uint8Array {
  if (nativeAddon) {
    return toUint8Array(nativeAddon.encodeStateVectorFromUpdateV1(toBuffer(update)));
  }
  return Y.encodeStateVectorFromUpdate(update);
}

export function diffUpdateV1(update: Uint8Array, stateVector: Uint8Array): Uint8Array {
  if (nativeAddon) {
    return toUint8Array(nativeAddon.diffUpdateV1(toBuffer(update), toBuffer(stateVector)));
  }
  return Y.diffUpdate(update, stateVector);
}

export function compactSnapshotV1(updates: readonly Uint8Array[]): {
  state: Uint8Array;
  stateVector: Uint8Array;
} {
  if (nativeAddon && updates.length > 0 && !isZstdV2Snapshot(updates[0]!)) {
    const out = nativeAddon.compactSnapshotV1(updates.map(toBuffer));
    return {
      state: toUint8Array(out.state),
      stateVector: toUint8Array(out.stateVector),
    };
  }
  const doc = new Y.Doc({ gc: true });
  try {
    // Apply updates directly in O(N) instead of calling O(N^2) mergeUpdatesV1 beforehand.
    for (let i = 0; i < updates.length; i += 1) {
      applyStoredSnapshotToDoc(doc, updates[i]!);
    }
    const state = Y.encodeStateAsUpdate(doc);
    const stateVector = Y.encodeStateVector(doc);
    return { state, stateVector };
  } finally {
    doc.destroy();
  }
}

export function compactStoredSnapshot(updates: readonly Uint8Array[]): {
  stored: Buffer;
  stateVector: Uint8Array;
} {
  if (nativeAddon && updates.length > 0) {
    if (isZstdV2Snapshot(updates[0]!) && nativeAddon.compactSnapshotV2Mixed) {
      const baseV2 = zstdDecompressSync(toBuffer(updates[0]!.subarray(4)));
      const restV1 = updates.slice(1).map(toBuffer);
      const out = nativeAddon.compactSnapshotV2Mixed(baseV2, restV1);
      return {
        stored: encodeStoredSnapshotFromV2(toUint8Array(out.stateV2)),
        stateVector: toUint8Array(out.stateVector),
      };
    }
    if (!isZstdV2Snapshot(updates[0]!)) {
      const out = nativeAddon.compactSnapshotV2(updates.map(toBuffer));
      return {
        stored: encodeStoredSnapshotFromV2(toUint8Array(out.stateV2)),
        stateVector: toUint8Array(out.stateVector),
      };
    }
  }
  const doc = new Y.Doc({ gc: true });
  try {
    for (let i = 0; i < updates.length; i += 1) {
      applyStoredSnapshotToDoc(doc, updates[i]!);
    }
    return encodeStoredSnapshotFromDoc(doc);
  } finally {
    doc.destroy();
  }
}

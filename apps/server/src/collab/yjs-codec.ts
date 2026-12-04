import * as Y from "yjs";

// Stateless Yjs V1 binary codec boundary modeled after AFFiNE's y-octo FFI surface.
// Keeping this layer pure Uint8Array -> Uint8Array allows swapping the implementation
// to a native Rust y-octo binding later without touching any caller.

export const MAX_YJS_UPDATE_BYTES = 16 * 1024 * 1024; // 16 MiB to cover large initial document seeds above 5-8 MiB REST limits
export const MAX_YJS_STATE_VECTOR_BYTES = 256 * 1024; // 256 KiB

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
  return Y.mergeUpdates([...updates]);
}

export function encodeStateVectorFromUpdateV1(update: Uint8Array): Uint8Array {
  return Y.encodeStateVectorFromUpdate(update);
}

export function diffUpdateV1(update: Uint8Array, stateVector: Uint8Array): Uint8Array {
  return Y.diffUpdate(update, stateVector);
}

export function compactSnapshotV1(updates: readonly Uint8Array[]): {
  state: Uint8Array;
  stateVector: Uint8Array;
} {
  const merged = mergeUpdatesV1(updates);
  const doc = new Y.Doc({ gc: true });
  try {
    Y.applyUpdate(doc, merged);
    const compacted = Y.encodeStateAsUpdate(doc);
    const stateVector = Y.encodeStateVector(doc);
    return { state: compacted, stateVector };
  } catch {
    // Fall back to lossless V1 merge if pending causal updates prevent full GC.
    return {
      state: merged,
      stateVector: encodeStateVectorFromUpdateV1(merged),
    };
  } finally {
    doc.destroy();
  }
}

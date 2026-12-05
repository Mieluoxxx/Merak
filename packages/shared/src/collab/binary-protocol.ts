/**
 * Zero-copy binary WebSocket frame protocol for Merak realtime collaboration data plane.
 *
 * All multi-byte integers are big-endian (network byte order).
 * Decoders return zero-copy Uint8Array subarray views into the incoming buffer.
 */

export const COLLAB_BIN_MAGIC = 0x4d; // 'M'

export const COLLAB_BIN_OP = {
  DOC_UPDATE: 0x10,
  DOC_UPDATE_BCAST: 0x11,
  DOC_ACK: 0x12,
  AWARENESS_PUT: 0x20,
  AWARENESS_BCAST: 0x21,
} as const;

export const COLLAB_BIN_FLAG_SEED = 0x01;

const DOC_UPDATE_HEADER_LEN = 13;
const DOC_UPDATE_BCAST_HEADER_LEN = 12;
const DOC_ACK_FRAME_LEN = 16;
const AWARENESS_PUT_HEADER_LEN = 8;
const AWARENESS_BCAST_HEADER_LEN = 4;

export interface DecodedClientDocUpdateFrame {
  op: typeof COLLAB_BIN_OP.DOC_UPDATE;
  roomAlias: number;
  collabGeneration: number;
  batchId: number;
  seed: boolean;
  payload: Uint8Array;
}

export interface DecodedClientAwarenessPutFrame {
  op: typeof COLLAB_BIN_OP.AWARENESS_PUT;
  roomAlias: number;
  clientId: number;
  payload: Uint8Array;
}

export type DecodedClientBinaryFrame =
  | DecodedClientDocUpdateFrame
  | DecodedClientAwarenessPutFrame;

export interface DecodedServerDocUpdateBcastFrame {
  op: typeof COLLAB_BIN_OP.DOC_UPDATE_BCAST;
  roomAlias: number;
  collabGeneration: number;
  seq: number;
  payload: Uint8Array;
}

export interface DecodedServerDocAckFrame {
  op: typeof COLLAB_BIN_OP.DOC_ACK;
  roomAlias: number;
  collabGeneration: number;
  seq: number;
  batchId: number;
}

export interface DecodedServerAwarenessBcastFrame {
  op: typeof COLLAB_BIN_OP.AWARENESS_BCAST;
  roomAlias: number;
  payload: Uint8Array;
}

export type DecodedServerBinaryFrame =
  | DecodedServerDocUpdateBcastFrame
  | DecodedServerDocAckFrame
  | DecodedServerAwarenessBcastFrame;

export function encodeDocUpdateFrame(
  roomAlias: number,
  collabGeneration: number,
  batchId: number,
  payload: Uint8Array,
  seed = false,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(DOC_UPDATE_HEADER_LEN + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = COLLAB_BIN_MAGIC;
  out[1] = COLLAB_BIN_OP.DOC_UPDATE;
  view.setUint16(2, roomAlias & 0xffff, false);
  view.setUint32(4, collabGeneration >>> 0, false);
  view.setUint32(8, batchId >>> 0, false);
  out[12] = seed ? COLLAB_BIN_FLAG_SEED : 0;
  out.set(payload, DOC_UPDATE_HEADER_LEN);
  return out;
}

export function encodeDocUpdateBcastFrame(
  roomAlias: number,
  collabGeneration: number,
  seq: number,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(DOC_UPDATE_BCAST_HEADER_LEN + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = COLLAB_BIN_MAGIC;
  out[1] = COLLAB_BIN_OP.DOC_UPDATE_BCAST;
  view.setUint16(2, roomAlias & 0xffff, false);
  view.setUint32(4, collabGeneration >>> 0, false);
  view.setUint32(8, seq >>> 0, false);
  out.set(payload, DOC_UPDATE_BCAST_HEADER_LEN);
  return out;
}

export function encodeDocAckFrame(
  roomAlias: number,
  collabGeneration: number,
  seq: number,
  batchId: number,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(DOC_ACK_FRAME_LEN);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = COLLAB_BIN_MAGIC;
  out[1] = COLLAB_BIN_OP.DOC_ACK;
  view.setUint16(2, roomAlias & 0xffff, false);
  view.setUint32(4, collabGeneration >>> 0, false);
  view.setUint32(8, seq >>> 0, false);
  view.setUint32(12, batchId >>> 0, false);
  return out;
}

export function encodeAwarenessPutFrame(
  roomAlias: number,
  clientId: number,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(AWARENESS_PUT_HEADER_LEN + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = COLLAB_BIN_MAGIC;
  out[1] = COLLAB_BIN_OP.AWARENESS_PUT;
  view.setUint16(2, roomAlias & 0xffff, false);
  view.setUint32(4, clientId >>> 0, false);
  out.set(payload, AWARENESS_PUT_HEADER_LEN);
  return out;
}

export function encodeAwarenessBcastFrame(
  roomAlias: number,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(AWARENESS_BCAST_HEADER_LEN + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = COLLAB_BIN_MAGIC;
  out[1] = COLLAB_BIN_OP.AWARENESS_BCAST;
  view.setUint16(2, roomAlias & 0xffff, false);
  out.set(payload, AWARENESS_BCAST_HEADER_LEN);
  return out;
}

export function decodeClientBinaryFrame(bytes: Uint8Array): DecodedClientBinaryFrame | null {
  if (bytes.byteLength < 4 || bytes[0] !== COLLAB_BIN_MAGIC) {
    return null;
  }
  const op = bytes[1];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (op === COLLAB_BIN_OP.DOC_UPDATE) {
    if (bytes.byteLength <= DOC_UPDATE_HEADER_LEN) return null;
    const roomAlias = view.getUint16(2, false);
    const collabGeneration = view.getUint32(4, false);
    const batchId = view.getUint32(8, false);
    const flags = bytes[12]!;
    return {
      op: COLLAB_BIN_OP.DOC_UPDATE,
      roomAlias,
      collabGeneration,
      batchId,
      seed: (flags & COLLAB_BIN_FLAG_SEED) !== 0,
      payload: bytes.subarray(DOC_UPDATE_HEADER_LEN),
    };
  }

  if (op === COLLAB_BIN_OP.AWARENESS_PUT) {
    if (bytes.byteLength <= AWARENESS_PUT_HEADER_LEN) return null;
    const roomAlias = view.getUint16(2, false);
    const clientId = view.getUint32(4, false);
    return {
      op: COLLAB_BIN_OP.AWARENESS_PUT,
      roomAlias,
      clientId,
      payload: bytes.subarray(AWARENESS_PUT_HEADER_LEN),
    };
  }

  return null;
}

export function decodeServerBinaryFrame(bytes: Uint8Array): DecodedServerBinaryFrame | null {
  if (bytes.byteLength < 4 || bytes[0] !== COLLAB_BIN_MAGIC) {
    return null;
  }
  const op = bytes[1];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (op === COLLAB_BIN_OP.DOC_UPDATE_BCAST) {
    if (bytes.byteLength <= DOC_UPDATE_BCAST_HEADER_LEN) return null;
    return {
      op: COLLAB_BIN_OP.DOC_UPDATE_BCAST,
      roomAlias: view.getUint16(2, false),
      collabGeneration: view.getUint32(4, false),
      seq: view.getUint32(8, false),
      payload: bytes.subarray(DOC_UPDATE_BCAST_HEADER_LEN),
    };
  }

  if (op === COLLAB_BIN_OP.DOC_ACK) {
    if (bytes.byteLength !== DOC_ACK_FRAME_LEN) return null;
    return {
      op: COLLAB_BIN_OP.DOC_ACK,
      roomAlias: view.getUint16(2, false),
      collabGeneration: view.getUint32(4, false),
      seq: view.getUint32(8, false),
      batchId: view.getUint32(12, false),
    };
  }

  if (op === COLLAB_BIN_OP.AWARENESS_BCAST) {
    if (bytes.byteLength <= AWARENESS_BCAST_HEADER_LEN) return null;
    return {
      op: COLLAB_BIN_OP.AWARENESS_BCAST,
      roomAlias: view.getUint16(2, false),
      payload: bytes.subarray(AWARENESS_BCAST_HEADER_LEN),
    };
  }

  return null;
}

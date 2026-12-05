export {
  createCollabService,
  type CollabErrorCode,
  type CollabService,
  type LoadDocStateResult,
  type PushDocUpdateResult,
  type UnprojectedMarkdownResult,
} from "./collab.service.js";
export {
  initNativeCollabEngine,
  type CollabEngineMode,
  type NativeCollabInitResult,
} from "./native-loader.js";
export {
  projectYjsDocToMarkdown,
  projectYjsUpdateToMarkdown,
} from "./yjs-markdown.js";
export {
  applyStoredSnapshotToDoc,
  compactSnapshotV1,
  compactStoredSnapshot,
  decodeBase64Bytes,
  decodeStoredSnapshotToV1,
  diffUpdateV1,
  encodeBytesBase64,
  encodeStateVectorFromUpdateV1,
  encodeStoredSnapshotFromDoc,
  encodeStoredSnapshotFromV2,
  getNativeCollabAddon,
  isZstdV2Snapshot,
  MAX_YJS_STATE_VECTOR_BYTES,
  MAX_YJS_UPDATE_BYTES,
  mergeUpdatesV1,
  registerNativeCollabAddon,
  validateUpdateV1,
  type NativeCollabAddon,
} from "./yjs-codec.js";

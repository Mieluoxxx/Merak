import * as Y from "yjs";

export interface CachedCollabDoc {
  doc: Y.Doc;
  collabGeneration: number;
  latestSeq: number;
  fromCache: boolean;
}

interface RamEntry {
  nodeId: string;
  doc: Y.Doc;
  collabGeneration: number;
  latestSeq: number;
  inUse: boolean;
}

interface IdbStoredDoc {
  nodeId: string;
  collabGeneration: number;
  latestSeq: number;
  stateV2: Uint8Array;
  updatedAt: number;
}

const MAX_RAM_DOCS = 20;
const IDB_DB_NAME = "merak-collab-cache-v1";
const IDB_STORE_NAME = "docs";
const IDB_MAX_ENTRIES = 100;

let idbOpenPromise: Promise<IDBDatabase | null> | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (idbOpenPromise) return idbOpenPromise;

  idbOpenPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(IDB_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME, { keyPath: "nodeId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbOpenPromise;
}

async function readIdbEntry(nodeId: string): Promise<IdbStoredDoc | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, "readonly");
      const store = tx.objectStore(IDB_STORE_NAME);
      const req = store.get(nodeId);
      req.onsuccess = () => {
        const val = req.result as IdbStoredDoc | undefined;
        if (val && val.stateV2 instanceof Uint8Array && val.stateV2.byteLength > 0) {
          resolve(val);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeIdbEntry(record: IdbStoredDoc): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, "readwrite");
      const store = tx.objectStore(IDB_STORE_NAME);
      store.put(record);
      tx.oncomplete = () => {
        void pruneIdbIfNeeded(db);
        resolve();
      };
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function deleteIdbEntry(nodeId: string): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, "readwrite");
      tx.objectStore(IDB_STORE_NAME).delete(nodeId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

let writeCounter = 0;
async function pruneIdbIfNeeded(db: IDBDatabase): Promise<void> {
  writeCounter += 1;
  if (writeCounter % 20 !== 0) return;
  try {
    const tx = db.transaction(IDB_STORE_NAME, "readwrite");
    const store = tx.objectStore(IDB_STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => {
      const items = (req.result as IdbStoredDoc[]) ?? [];
      if (items.length <= IDB_MAX_ENTRIES) return;
      items.sort((a, b) => a.updatedAt - b.updatedAt);
      const excess = items.slice(0, items.length - IDB_MAX_ENTRIES);
      for (const item of excess) {
        store.delete(item.nodeId);
      }
    };
  } catch {
    // ignore background prune errors
  }
}

class CollabDocCache {
  private readonly ram = new Map<string, RamEntry>();

  /**
   * Acquires a Y.Doc for `nodeId`. Returns a warm cached Y.Doc from RAM LRU when available
   * (0ms instant page revisit) or creates a fresh Y.Doc otherwise.
   */
  acquire(nodeId: string): CachedCollabDoc {
    const existing = this.ram.get(nodeId);
    if (existing && !existing.inUse) {
      existing.inUse = true;
      // Touch LRU order.
      this.ram.delete(nodeId);
      this.ram.set(nodeId, existing);
      return {
        doc: existing.doc,
        collabGeneration: existing.collabGeneration,
        latestSeq: existing.latestSeq,
        fromCache: true,
      };
    }

    const doc = new Y.Doc();
    return {
      doc,
      collabGeneration: 0,
      latestSeq: 0,
      fromCache: false,
    };
  }

  /**
   * Loads a V2 binary snapshot from IndexedDB (bounded by a short timeout so slow storage never blocks WS join).
   */
  async loadFromIdb(
    nodeId: string,
    timeoutMs = 35,
  ): Promise<{ collabGeneration: number; latestSeq: number; stateV2: Uint8Array } | null> {
    try {
      const result = await Promise.race([
        readIdbEntry(nodeId),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
      if (!result) return null;
      return {
        collabGeneration: result.collabGeneration,
        latestSeq: result.latestSeq,
        stateV2: result.stateV2,
      };
    } catch {
      return null;
    }
  }

  /**
   * Retains a valid synced Y.Doc in the RAM LRU pool and persists its compact V2 snapshot to IndexedDB.
   */
  release(
    nodeId: string,
    doc: Y.Doc,
    collabGeneration: number,
    latestSeq: number,
  ): void {
    const prev = this.ram.get(nodeId);
    if (prev && prev.doc !== doc) {
      if (!prev.inUse) {
        try {
          prev.doc.destroy();
        } catch {
          // ignore
        }
      }
    }

    this.ram.delete(nodeId);
    this.ram.set(nodeId, {
      nodeId,
      doc,
      collabGeneration,
      latestSeq,
      inUse: false,
    });
    this.evictOverflow();

    try {
      const stateV2 = Y.encodeStateAsUpdateV2(doc);
      if (stateV2.byteLength > 2) {
        void writeIdbEntry({
          nodeId,
          collabGeneration,
          latestSeq,
          stateV2,
          updatedAt: Date.now(),
        });
      }
    } catch {
      // Ignore IDB serialization errors on background persist
    }
  }

  /**
   * Persists a synced doc snapshot to IndexedDB while the document remains open (e.g. after idle or pagehide).
   */
  persistSnapshot(nodeId: string, doc: Y.Doc, collabGeneration: number, latestSeq: number): void {
    try {
      const stateV2 = Y.encodeStateAsUpdateV2(doc);
      if (stateV2.byteLength > 2) {
        void writeIdbEntry({
          nodeId,
          collabGeneration,
          latestSeq,
          stateV2,
          updatedAt: Date.now(),
        });
      }
    } catch {
      // ignore
    }
  }

  /**
   * Evicts a document from both RAM LRU and IndexedDB (e.g. on collab.sync.reset, seed conflict, or deletion).
   */
  evict(nodeId: string): void {
    const existing = this.ram.get(nodeId);
    if (existing) {
      this.ram.delete(nodeId);
      if (!existing.inUse) {
        try {
          existing.doc.destroy();
        } catch {
          // ignore
        }
      }
    }
    void deleteIdbEntry(nodeId);
  }

  private evictOverflow(): void {
    if (this.ram.size <= MAX_RAM_DOCS) return;
    for (const [id, entry] of this.ram.entries()) {
      if (this.ram.size <= MAX_RAM_DOCS) break;
      if (entry.inUse) continue;
      this.ram.delete(id);
      try {
        entry.doc.destroy();
      } catch {
        // ignore
      }
    }
  }
}

export const collabDocCache = new CollabDocCache();

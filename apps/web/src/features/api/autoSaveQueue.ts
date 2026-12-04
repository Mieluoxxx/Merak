import type { NodeDetailDto, UpdateNodeInput } from "@merak/shared";

export interface NodePatchPayload {
  content?: string;
  title?: string;
  collabSync?: boolean;
  collabGeneration?: number;
  collabSeq?: number;
}

export interface NodeSaveState {
  inFlight: boolean;
  hasQueued: boolean;
  lastOutcome: "saved" | "error" | null;
}

export interface NodeSaveQueueDeps {
  getExpectedVersion: (nodeId: string) => number | undefined;
  sendPatch: (
    nodeId: string,
    payload: UpdateNodeInput,
    options?: { keepalive?: boolean },
  ) => Promise<NodeDetailDto>;
  onSaved: (nodeId: string, updated: NodeDetailDto, sent: NodePatchPayload) => void;
  onError: (nodeId: string, error: unknown, sent: NodePatchPayload) => void;
  onStateChange?: (nodeId: string, state: NodeSaveState) => void;
}

interface NodeSlot {
  // Keep metadata/title patches separate from CRDT content projections so collabSync stays strictly content-only.
  queuedRegular: NodePatchPayload | null;
  queuedCollab: NodePatchPayload | null;
  queuedKeepalive: boolean;
  inFlight: Promise<void> | null;
}

export interface NodeSaveQueue {
  enqueue: (
    nodeId: string,
    patch: NodePatchPayload,
    options?: { keepalive?: boolean },
  ) => Promise<void>;
  isBusy: (nodeId: string) => boolean;
  flush: (nodeId?: string, options?: { keepalive?: boolean }) => Promise<void>;
}

function mergeRegularPatch(
  base: NodePatchPayload | null,
  incoming: NodePatchPayload,
): NodePatchPayload {
  const next: NodePatchPayload = base ? { ...base } : {};
  if (incoming.content !== undefined) {
    next.content = incoming.content;
  }
  if (incoming.title !== undefined) {
    next.title = incoming.title;
  }
  return next;
}

function mergeCollabPatch(
  base: NodePatchPayload | null,
  incoming: NodePatchPayload,
): NodePatchPayload {
  if (!base) return { ...incoming, collabSync: true };
  const baseGen = base.collabGeneration ?? 0;
  const inGen = incoming.collabGeneration ?? baseGen;
  if (inGen < baseGen) return base;
  if (inGen === baseGen && (incoming.collabSeq ?? 0) < (base.collabSeq ?? 0)) {
    return base;
  }
  return {
    content: incoming.content ?? base.content,
    collabSync: true,
    collabGeneration: inGen || undefined,
    collabSeq: Math.max(base.collabSeq ?? 0, incoming.collabSeq ?? 0),
  };
}

export function createNodeSaveQueue(deps: NodeSaveQueueDeps): NodeSaveQueue {
  const slots = new Map<string, NodeSlot>();

  const getSlot = (nodeId: string): NodeSlot => {
    let slot = slots.get(nodeId);
    if (!slot) {
      slot = {
        queuedRegular: null,
        queuedCollab: null,
        queuedKeepalive: false,
        inFlight: null,
      };
      slots.set(nodeId, slot);
    }
    return slot;
  };

  const hasQueued = (slot: NodeSlot): boolean =>
    slot.queuedRegular !== null || slot.queuedCollab !== null;

  const notifyState = (
    nodeId: string,
    slot: NodeSlot,
    lastOutcome: "saved" | "error" | null = null,
  ) => {
    deps.onStateChange?.(nodeId, {
      inFlight: slot.inFlight !== null,
      hasQueued: hasQueued(slot),
      lastOutcome,
    });
  };

  const startDrain = (nodeId: string, slot: NodeSlot): Promise<void> => {
    if (slot.inFlight) {
      return slot.inFlight;
    }

    let lastOutcome: "saved" | "error" | null = null;

    const drainPromise = (async () => {
      while (hasQueued(slot)) {
        const keepalive = slot.queuedKeepalive;
        let batch: NodePatchPayload;
        if (slot.queuedRegular !== null) {
          batch = slot.queuedRegular;
          slot.queuedRegular = null;
        } else {
          batch = slot.queuedCollab!;
          slot.queuedCollab = null;
        }
        if (!hasQueued(slot)) {
          slot.queuedKeepalive = false;
        }
        notifyState(nodeId, slot);

        const isCollab = batch.collabSync === true && batch.title === undefined;
        const expectedVersion = isCollab ? undefined : deps.getExpectedVersion(nodeId);
        const requestBody: UpdateNodeInput = {
          ...(batch.content !== undefined ? { content: batch.content } : {}),
          ...(batch.title !== undefined ? { title: batch.title } : {}),
          ...(isCollab
            ? {
                collabSync: true,
                ...(batch.collabGeneration !== undefined
                  ? { collabGeneration: batch.collabGeneration }
                  : {}),
                ...(batch.collabSeq !== undefined ? { collabSeq: batch.collabSeq } : {}),
              }
            : {}),
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        };

        try {
          const updated = await deps.sendPatch(
            nodeId,
            requestBody,
            keepalive ? { keepalive: true } : undefined,
          );
          deps.onSaved(nodeId, updated, batch);
          lastOutcome = "saved";
        } catch (err) {
          deps.onError(nodeId, err, batch);
          lastOutcome = "error";
        }
      }
    })().finally(() => {
      slot.inFlight = null;
      if (!hasQueued(slot)) {
        slots.delete(nodeId);
        notifyState(nodeId, slot, lastOutcome);
      } else {
        notifyState(nodeId, slot, lastOutcome);
        void startDrain(nodeId, slot);
      }
    });

    slot.inFlight = drainPromise;
    notifyState(nodeId, slot);
    return drainPromise;
  };

  return {
    enqueue(nodeId, patch, options) {
      const slot = getSlot(nodeId);
      if (patch.collabSync && patch.title === undefined) {
        slot.queuedCollab = mergeCollabPatch(slot.queuedCollab, patch);
      } else {
        // Split mixed patches so title/metadata writes never collide with content-only CRDT projections.
        const { collabSync, collabGeneration, collabSeq, ...rest } = patch;
        if (collabSync && rest.content !== undefined && rest.title !== undefined) {
          slot.queuedRegular = mergeRegularPatch(slot.queuedRegular, { title: rest.title });
          slot.queuedCollab = mergeCollabPatch(slot.queuedCollab, {
            content: rest.content,
            collabSync: true,
            collabGeneration,
            collabSeq,
          });
        } else {
          slot.queuedRegular = mergeRegularPatch(slot.queuedRegular, rest);
        }
      }
      if (options?.keepalive) {
        slot.queuedKeepalive = true;
      }
      notifyState(nodeId, slot);
      return startDrain(nodeId, slot);
    },

    isBusy(nodeId) {
      const slot = slots.get(nodeId);
      return Boolean(slot && (slot.inFlight !== null || hasQueued(slot)));
    },

    async flush(nodeId, options) {
      if (nodeId) {
        const slot = slots.get(nodeId);
        if (!slot) return;
        if (options?.keepalive) {
          slot.queuedKeepalive = true;
        }
        if (slot.inFlight) {
          await slot.inFlight;
        } else if (hasQueued(slot)) {
          await startDrain(nodeId, slot);
        }
        return;
      }

      const targets = Array.from(slots.entries());
      await Promise.all(
        targets.map(async ([id, slot]) => {
          if (options?.keepalive) {
            slot.queuedKeepalive = true;
          }
          if (slot.inFlight) {
            await slot.inFlight;
          } else if (hasQueued(slot)) {
            await startDrain(id, slot);
          }
        }),
      );
    },
  };
}

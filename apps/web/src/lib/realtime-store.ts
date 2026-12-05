import type { CollabPeerPresence } from "@merak/shared";
import { create } from "zustand";
import type { StaleConflictEvent } from "../layout/StaleConflictBanner.js";

export type WsConnectionState = "idle" | "connecting" | "open" | "reconnecting" | "closed";

interface RealtimeStoreState {
  connectionState: WsConnectionState;
  activeNodePeers: readonly CollabPeerPresence[];
  conflictEvent: StaleConflictEvent | null;
  setConnectionState: (state: WsConnectionState) => void;
  setActiveNodePeers: (peers: readonly CollabPeerPresence[]) => void;
  setConflictEvent: (conflict: StaleConflictEvent | null) => void;
  clearConflictIfDifferentNode: (nodeId: string | null) => void;
}

const EMPTY_PEERS: readonly CollabPeerPresence[] = [];

export const useRealtimeStore = create<RealtimeStoreState>((set) => ({
  connectionState: "idle",
  activeNodePeers: EMPTY_PEERS,
  conflictEvent: null,
  setConnectionState: (connectionState) =>
    set((prev) => (prev.connectionState === connectionState ? prev : { connectionState })),
  setActiveNodePeers: (activeNodePeers) =>
    set((prev) =>
      prev.activeNodePeers.length === 0 && activeNodePeers.length === 0
        ? prev
        : { activeNodePeers },
    ),
  setConflictEvent: (conflictEvent) =>
    set((prev) => (prev.conflictEvent === conflictEvent ? prev : { conflictEvent })),
  clearConflictIfDifferentNode: (nodeId) =>
    set((prev) => {
      const nextConflict =
        prev.conflictEvent && prev.conflictEvent.nodeId !== nodeId ? null : prev.conflictEvent;
      if (nextConflict === prev.conflictEvent && prev.activeNodePeers.length === 0) {
        return prev;
      }
      return { conflictEvent: nextConflict, activeNodePeers: EMPTY_PEERS };
    }),
}));

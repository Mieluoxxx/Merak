import type { CollabPeerPresence } from "@merak/shared";
import {
  Avatar,
  AvatarFallback,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@merak/ui";
import { colors } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Bot } from "lucide-react";
import { memo, useMemo, type CSSProperties } from "react";
import "./collab-presence.css";

export interface CollabPresenceBarProps {
  peers: readonly CollabPeerPresence[];
  currentUserId?: string | null;
  onSelectPeer?: (peer: CollabPeerPresence) => void;
}

const MAX_VISIBLE_AVATARS = 4;

const styles = stylex.create({
  ringHost: {
    color: colors.textMuted,
  },
  writingColor: {
    color: colors.text,
  },
  bgBorder: {
    borderColor: colors.bg,
  },
});

function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function formatWritingSummary(editingPeers: readonly CollabPeerPresence[]): string {
  if (editingPeers.length === 0) return "";
  if (editingPeers.length === 1) {
    const peer = editingPeers[0]!;
    return peer.actorType === "agent"
      ? `${peer.name} is editing…`
      : `${peer.name} is writing…`;
  }
  if (editingPeers.length === 2) {
    return `${editingPeers[0]!.name} & ${editingPeers[1]!.name} are writing…`;
  }
  return `${editingPeers[0]!.name}, ${editingPeers[1]!.name} +${editingPeers.length - 2} writing…`;
}

export const CollabPresenceBar = memo(function CollabPresenceBar({
  peers,
  currentUserId,
  onSelectPeer,
}: CollabPresenceBarProps) {
  const uniquePeers = useMemo(() => {
    const byKey = new Map<string, CollabPeerPresence>();
    for (const peer of peers) {
      // Hide current human user's own tabs from the peer bar, but keep AI Agent presence visible.
      if (peer.actorType !== "agent" && currentUserId && peer.userId === currentUserId) {
        continue;
      }
      const dedupeKey =
        peer.actorType === "agent" ? `agent:${peer.clientKey}` : `user:${peer.userId}`;
      const existing = byKey.get(dedupeKey);
      if (!existing) {
        byKey.set(dedupeKey, peer);
      } else {
        byKey.set(dedupeKey, {
          ...existing,
          state:
            existing.state === "editing" || peer.state === "editing" ? "editing" : "viewing",
          lastActiveAt: Math.max(existing.lastActiveAt, peer.lastActiveAt),
          clientId: peer.clientId ?? existing.clientId,
        });
      }
    }

    return [...byKey.values()].sort((a, b) => {
      if (a.state !== b.state) return a.state === "editing" ? -1 : 1;
      if (a.actorType !== b.actorType) return a.actorType === "agent" ? -1 : 1;
      return b.lastActiveAt - a.lastActiveAt;
    });
  }, [peers, currentUserId]);

  if (uniquePeers.length === 0) {
    return null;
  }

  const editingPeers = uniquePeers.filter((peer) => peer.state === "editing");
  const visibleAvatars = uniquePeers.slice(0, MAX_VISIBLE_AVATARS);
  const overflowPeers = uniquePeers.slice(MAX_VISIBLE_AVATARS);
  const primaryEditing = editingPeers[0] ?? null;

  const hostProps = stylex.props(styles.ringHost);
  const writingProps = stylex.props(styles.writingColor);
  const bgBorderProps = stylex.props(styles.bgBorder);

  return (
    <div
      data-slot="merak-collab-presence"
      {...hostProps}
      className={`merak-presence-bar ${hostProps.className ?? ""}`}
    >
      {primaryEditing ? (
        <span
          role="status"
          aria-live="polite"
          data-merak-writing="true"
          {...writingProps}
          className={`merak-presence-writing ${writingProps.className ?? ""}`}
          style={
            {
              ...writingProps.style,
              "--merak-presence-accent": primaryEditing.color,
            } as CSSProperties
          }
          title={editingPeers.map((p) => p.name).join(", ")}
        >
          {primaryEditing.actorType === "agent" ? (
            <Bot size={12} aria-hidden="true" style={{ color: primaryEditing.color, flexShrink: 0 }} />
          ) : (
            <span className="merak-presence-dot" aria-hidden="true" />
          )}
          <span className="merak-presence-writing-text">
            {formatWritingSummary(editingPeers)}
          </span>
        </span>
      ) : null}

      <div
        className="merak-presence-avatars"
        aria-label={`${uniquePeers.length} active ${uniquePeers.length === 1 ? "collaborator" : "collaborators"}`}
      >
        {overflowPeers.length > 0 ? (
          <Tooltip>
            <TooltipTrigger
              type="button"
              className="merak-presence-overflow"
              aria-label={`${overflowPeers.length} more active collaborators`}
            >
              +{overflowPeers.length}
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {overflowPeers
                .map((p) => `${p.name} (${p.state === "editing" ? "writing" : "viewing"})`)
                .join(", ")}
            </TooltipContent>
          </Tooltip>
        ) : null}

        {[...visibleAvatars].reverse().map((peer) => {
          const statusLabel =
            peer.state === "editing"
              ? peer.actorType === "agent"
                ? "editing"
                : "writing"
              : "viewing";
          const tooltipText =
            peer.actorType === "agent"
              ? `${peer.name} (${statusLabel})`
              : `${peer.name} (${statusLabel}) — Click to jump to cursor`;
          return (
            <Tooltip key={peer.actorType === "agent" ? peer.clientKey : peer.userId}>
              <TooltipTrigger
                type="button"
                {...bgBorderProps}
                className={`merak-presence-avatar ${bgBorderProps.className ?? ""}`}
                data-collab-peer={peer.userId}
                data-collab-state={peer.state}
                style={
                  {
                    ...bgBorderProps.style,
                    "--merak-peer-color": peer.color,
                  } as CSSProperties
                }
                aria-label={`${peer.name} (${statusLabel})`}
                onClick={() => onSelectPeer?.(peer)}
              >
                <Avatar className="merak-presence-avatar-inner">
                  <AvatarFallback>
                    {peer.actorType === "agent" ? (
                      <Bot size={12} aria-hidden="true" />
                    ) : (
                      getInitials(peer.name)
                    )}
                  </AvatarFallback>
                </Avatar>
                {peer.state === "editing" ? (
                  <span
                    {...bgBorderProps}
                    className={`merak-presence-avatar-active-dot ${bgBorderProps.className ?? ""}`}
                    aria-hidden="true"
                  />
                ) : null}
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {tooltipText}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
});

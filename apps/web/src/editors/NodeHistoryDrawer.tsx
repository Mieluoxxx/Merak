import type { NodeDetailDto, NodeRevisionDto } from "@merak/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  toast,
} from "@merak/ui";
import { colors, font, radius, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, History, Lock, RotateCcw, User, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  fetchNodeRevision,
  fetchNodeRevisions,
  formatBytes,
  restoreNodeRevision,
  workspaceQueryKeys,
} from "../features/api/workspace-api.js";
import { formatFullTimestamp, formatRelativeTimestamp } from "./shared.js";

export interface NodeHistoryDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  node: NodeDetailDto;
  onRestored: (updated: NodeDetailDto) => void;
}

const NARROW_HISTORY_MEDIA = "@media (max-width: 639px)" as const;

const styles = stylex.create({
  content: {
    position: "fixed",
    top: 0,
    right: 0,
    bottom: 0,
    left: "auto",
    transform: "none",
    width: {
      default: "min(780px, 94dvw)",
      [NARROW_HISTORY_MEDIA]: "100dvw",
    },
    maxWidth: "100dvw",
    height: "100dvh",
    maxHeight: "100dvh",
    margin: 0,
    padding: 0,
    borderRadius: 0,
    borderLeftWidth: {
      default: "1px",
      [NARROW_HISTORY_MEDIA]: 0,
    },
    borderLeftStyle: "solid",
    borderLeftColor: colors.border,
    backgroundColor: colors.bgElevated,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    paddingTop: "max(12px, env(safe-area-inset-top, 0px))",
    paddingBottom: space.md,
    paddingLeft: {
      default: space.lg,
      [NARROW_HISTORY_MEDIA]: "max(12px, env(safe-area-inset-left, 0px))",
    },
    paddingRight: {
      default: space.lg,
      [NARROW_HISTORY_MEDIA]: "max(12px, env(safe-area-inset-right, 0px))",
    },
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    flexShrink: 0,
  },
  headerLeft: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    minWidth: 0,
  },
  headerTitle: {
    margin: 0,
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
  },
  closeBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "28px",
    height: "28px",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    cursor: "pointer",
  },
  body: {
    display: "grid",
    gridTemplateColumns: {
      default: "250px minmax(0, 1fr)",
      [NARROW_HISTORY_MEDIA]: "minmax(0, 1fr)",
    },
    gridTemplateRows: {
      default: "minmax(0, 1fr)",
      [NARROW_HISTORY_MEDIA]: "minmax(130px, 34%) minmax(0, 1fr)",
    },
    flex: "1 1 auto",
    minHeight: 0,
    overflow: "hidden",
    paddingBottom: "env(safe-area-inset-bottom, 0px)",
  },
  listPane: {
    borderRightWidth: {
      default: "1px",
      [NARROW_HISTORY_MEDIA]: 0,
    },
    borderRightStyle: "solid",
    borderRightColor: colors.borderSubtle,
    borderBottomWidth: {
      default: 0,
      [NARROW_HISTORY_MEDIA]: "1px",
    },
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: space.sm,
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  revItem: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    width: "100%",
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radius.md,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.text,
    textAlign: "left",
    cursor: "pointer",
  },
  revItemActive: {
    backgroundColor: colors.bgActive,
    borderColor: colors.border,
  },
  revTop: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.xs,
  },
  revTime: {
    fontSize: "11px",
    color: colors.textMuted,
  },
  revActor: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    fontSize: font.sizeXs,
    color: colors.textMuted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  revSummary: {
    fontSize: "11px",
    color: colors.textSubtle,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  previewPane: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
  },
  previewBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
    paddingBlock: space.sm,
    paddingInline: space.lg,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgSubtle,
    flexShrink: 0,
  },
  previewMeta: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  previewTitle: {
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  previewSub: {
    fontSize: "11px",
    color: colors.textMuted,
  },
  previewScroll: {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    padding: space.lg,
  },
  previewCode: {
    margin: 0,
    padding: 0,
    backgroundColor: "transparent",
    fontFamily: font.mono,
    fontSize: font.sizeXs,
    lineHeight: 1.6,
    color: colors.text,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  emptyText: {
    padding: space.lg,
    fontSize: font.sizeSm,
    color: colors.textMuted,
  },
  lockHint: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    fontSize: font.sizeXs,
    color: colors.textMuted,
  },
});

function formatSnapshotContent(type: NodeDetailDto["type"], content: string): string {
  if (type === "excalidraw" || type === "canvas") {
    try {
      return JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      return content;
    }
  }
  return content || "(empty)";
}

export function NodeHistoryDrawer({
  open,
  onOpenChange,
  node,
  onRestored,
}: NodeHistoryDrawerProps) {
  const queryClient = useQueryClient();
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);

  const revisionsQuery = useQuery({
    queryKey: workspaceQueryKeys.revisions(node.id),
    queryFn: () => fetchNodeRevisions(node.id, 40),
    enabled: open,
  });

  const revisions: NodeRevisionDto[] = revisionsQuery.data ?? [];

  useEffect(() => {
    if (!open) {
      setSelectedVersion(null);
      return;
    }
    if (revisions.length > 0 && (selectedVersion === null || !revisions.some((r) => r.version === selectedVersion))) {
      setSelectedVersion(revisions[0]!.version);
    }
  }, [open, revisions, selectedVersion]);

  const activeVersion = selectedVersion ?? revisions[0]?.version ?? null;
  const detailQuery = useQuery({
    queryKey: workspaceQueryKeys.revision(node.id, activeVersion ?? 0),
    queryFn: () => fetchNodeRevision(node.id, activeVersion!),
    enabled: open && activeVersion !== null,
  });

  const restoreMutation = useMutation({
    mutationFn: (version: number) => restoreNodeRevision(node.id, version),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.revisions(node.id),
      });
      onRestored(updated);
      toast.success(`Restored to v${updated.version} from v${activeVersion}`);
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to restore version");
    },
  });

  const selectedSummary = revisions.find((r) => r.version === activeVersion) ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      <DialogContent {...stylex.props(styles.content)}>
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.headerLeft)}>
            <History size={16} aria-hidden="true" />
            <DialogTitle {...stylex.props(styles.headerTitle)}>
              Version history · {node.title}
            </DialogTitle>
          </div>
          <DialogClose aria-label="Close version history" {...stylex.props(styles.closeBtn)}>
            <X size={16} />
          </DialogClose>
        </div>

        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.listPane)}>
            {revisionsQuery.isLoading ? (
              <div {...stylex.props(styles.emptyText)}>Loading revisions...</div>
            ) : revisions.length === 0 ? (
              <div {...stylex.props(styles.emptyText)}>No revisions recorded yet.</div>
            ) : (
              revisions.map((rev) => {
                const isSelected = rev.version === activeVersion;
                const isCurrent = rev.version === node.version;
                const actorLabel =
                  rev.actorType === "agent"
                    ? `Agent · ${rev.tokenName || rev.actorName || rev.actorId}`
                    : rev.actorName || rev.actorId;
                const revTimestamp = rev.updatedAt ?? rev.createdAt;
                const editCount = rev.editCount ?? 1;
                return (
                  <button
                    key={rev.id}
                    type="button"
                    onClick={() => setSelectedVersion(rev.version)}
                    {...stylex.props(styles.revItem, isSelected && styles.revItemActive)}
                  >
                    <div {...stylex.props(styles.revTop)}>
                      <Badge tone={isCurrent ? "accent" : "neutral"}>
                        v{rev.version}
                        {isCurrent ? " · Current" : ""}
                      </Badge>
                      <span
                        {...stylex.props(styles.revTime)}
                        title={formatFullTimestamp(revTimestamp)}
                      >
                        {formatRelativeTimestamp(revTimestamp)}
                      </span>
                    </div>
                    <span {...stylex.props(styles.revActor)}>
                      {rev.actorType === "agent" ? (
                        <Bot size={11} aria-hidden="true" />
                      ) : (
                        <User size={11} aria-hidden="true" />
                      )}
                      <span>{actorLabel}</span>
                    </span>
                    {rev.summary || editCount > 1 ? (
                      <span {...stylex.props(styles.revSummary)}>
                        {rev.summary ?? "update"}
                        {editCount > 1 ? ` · ${editCount} edits` : ""}
                      </span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>

          <div {...stylex.props(styles.previewPane)}>
            {selectedSummary ? (
              <>
                <div {...stylex.props(styles.previewBar)}>
                  <div {...stylex.props(styles.previewMeta)}>
                    <span {...stylex.props(styles.previewTitle)}>
                      v{selectedSummary.version} · {detailQuery.data?.title ?? selectedSummary.title}
                    </span>
                    <span {...stylex.props(styles.previewSub)}>
                      {formatFullTimestamp(selectedSummary.updatedAt ?? selectedSummary.createdAt)}
                      {selectedSummary.summary ? ` · ${selectedSummary.summary}` : ""}
                      {selectedSummary.editCount && selectedSummary.editCount > 1
                        ? ` · ${selectedSummary.editCount} edits`
                        : ""}
                      {selectedSummary.contentBytes !== undefined
                        ? ` · ${formatBytes(selectedSummary.contentBytes)}`
                        : ""}
                    </span>
                  </div>

                  {node.isLocked ? (
                    <span {...stylex.props(styles.lockHint)}>
                      <Lock size={12} aria-hidden="true" />
                      <span>Unlock page to restore</span>
                    </span>
                  ) : (
                    <Button
                      type="button"
                      data-variant="solid"
                      disabled={
                        selectedSummary.version === node.version || restoreMutation.isPending
                      }
                      onClick={() => restoreMutation.mutate(selectedSummary.version)}
                    >
                      <RotateCcw size={13} />
                      <span>
                        {restoreMutation.isPending
                          ? "Restoring..."
                          : selectedSummary.version === node.version
                            ? "Current version"
                            : `Restore v${selectedSummary.version}`}
                      </span>
                    </Button>
                  )}
                </div>

                <div {...stylex.props(styles.previewScroll)}>
                  {detailQuery.isLoading ? (
                    <div {...stylex.props(styles.emptyText)}>Loading snapshot...</div>
                  ) : detailQuery.isError ? (
                    <div {...stylex.props(styles.emptyText)}>
                      Failed to load snapshot content.
                    </div>
                  ) : (
                    <pre {...stylex.props(styles.previewCode)}>
                      {formatSnapshotContent(node.type, detailQuery.data?.content ?? "")}
                    </pre>
                  )}
                </div>
              </>
            ) : (
              <div {...stylex.props(styles.emptyText)}>Select a revision to preview.</div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

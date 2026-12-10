import {
  computeInlineDiff,
  computeMarkdownBlockDiff,
  computeTextDiff,
  type NodeDetailDto,
  type NodeRevisionDto,
  parseMarkdownBlocks,
} from "@merak/shared";
import {
  Badge,
  Button,
  toast,
} from "@merak/ui";
import { colors, font, radius, shadow, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Bookmark,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  fetchNodeRevision,
  fetchNodeRevisions,
  formatBytes,
  restoreNodeRevision,
  updateNodeRevision,
  workspaceQueryKeys,
} from "../features/api/workspace-api.js";
import "./history.css";
import {
  formatNotionTimestamp,
  groupRevisions,
  renderInlineDiffSpans,
  renderMarkdownBlock,
  type RevisionGroupingMode,
} from "./historyUtils.js";
import { formatFullTimestamp } from "./shared.js";

export interface NodeHistoryDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  node: NodeDetailDto;
  initialVersion?: number | null;
  readOnly?: boolean;
  onRestored: (updated: NodeDetailDto) => void;
}

type DiffCompareMode = "prev" | "current" | "snapshot";

const PAGE_SIZE = 40;
const MAX_FULL_RAW_DIFF_LINES = 4000;
const NARROW_MEDIA = "@media (max-width: 767px)" as const;

const GROUPING_OPTIONS: readonly { id: RevisionGroupingMode; label: string }[] = [
  { id: "1m", label: "1 分钟" },
  { id: "15m", label: "15 分钟" },
  { id: "1h", label: "1 小时" },
  { id: "bookmarks", label: "书签" },
];

const styles = stylex.create({
  shell: {
    display: "grid",
    gridTemplateColumns: {
      default: "268px minmax(0, 1fr)",
      [NARROW_MEDIA]: "minmax(0, 1fr)",
    },
    gridTemplateRows: {
      default: "minmax(0, 1fr)",
      [NARROW_MEDIA]: "minmax(180px, 34dvh) minmax(0, 1fr)",
    },
    width: "100%",
    height: "100%",
    backgroundColor: colors.bg,
    color: colors.text,
    fontFamily: font.sans,
    overflow: "hidden",
  },
  shellSidebarCollapsed: {
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
  },
  sidebar: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    backgroundColor: colors.bgSubtle,
    borderRightWidth: {
      default: "1px",
      [NARROW_MEDIA]: 0,
    },
    borderRightStyle: "solid",
    borderRightColor: colors.borderSubtle,
    borderBottomWidth: {
      default: 0,
      [NARROW_MEDIA]: "1px",
    },
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    overflow: "hidden",
  },
  sidebarHeader: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "14px",
    paddingBottom: "10px",
    paddingInline: "14px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    flexShrink: 0,
  },
  sidebarTitleRow: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "8px",
  },
  sidebarHeadingWrap: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  sidebarEyebrow: {
    fontSize: "11px",
    fontWeight: 500,
    color: colors.textMuted,
    lineHeight: 1.2,
  },
  sidebarDocTitle: {
    margin: 0,
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  iconBtn: {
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
    flexShrink: 0,
  },
  groupWrap: {
    position: "relative",
    alignSelf: "flex-start",
  },
  groupTrigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    paddingBlock: "4px",
    paddingInline: "8px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    borderRadius: radius.sm,
    backgroundColor: {
      default: colors.bgHover,
      ":hover": colors.bgActive,
    },
    color: colors.text,
    fontSize: "12px",
    fontWeight: 500,
    fontFamily: font.sans,
    cursor: "pointer",
  },
  groupPopover: {
    position: "absolute",
    top: "calc(100% + 4px)",
    left: 0,
    zIndex: 40,
    width: "184px",
    padding: "6px",
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.bgElevated,
    boxShadow: shadow.md,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  groupPopoverTitle: {
    fontSize: "11px",
    color: colors.textMuted,
    paddingBlock: "4px",
    paddingInline: "8px",
    userSelect: "none",
  },
  groupOption: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    paddingBlock: "6px",
    paddingInline: "8px",
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.text,
    fontSize: font.sizeSm,
    fontFamily: font.sans,
    textAlign: "left",
    cursor: "pointer",
  },
  groupOptionActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accentSubtle,
  },
  listScroll: {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: "8px",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  revRow: {
    position: "relative",
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "6px",
    width: "100%",
    paddingBlock: "9px",
    paddingInline: "10px",
    borderWidth: 0,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.text,
    textAlign: "left",
    cursor: "pointer",
    fontFamily: font.sans,
  },
  revRowActive: {
    backgroundColor: colors.bgActive,
    borderBottomColor: "transparent",
  },
  revRowMain: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    minWidth: 0,
    flex: "1 1 auto",
  },
  revTimeLine: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
  },
  revPinTag: {
    display: "inline-flex",
    alignItems: "center",
    gap: "3px",
    fontSize: "11px",
    fontWeight: 500,
    color: colors.accent,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  revActorsLine: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "8px",
    fontSize: "12px",
    color: colors.textMuted,
  },
  revActorChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  actorDot: {
    width: "7px",
    height: "7px",
    borderRadius: radius.full,
    flexShrink: 0,
  },
  revMetaLine: {
    fontSize: "11px",
    color: colors.textSubtle,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  revRowActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
    paddingTop: "1px",
  },
  bookmarkBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "24px",
    height: "24px",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textSubtle,
    cursor: "pointer",
  },
  bookmarkBtnPinned: {
    color: colors.accent,
  },
  loadMoreBtn: {
    marginTop: "8px",
    width: "100%",
    paddingBlock: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    fontSize: "12px",
    fontFamily: font.sans,
    cursor: "pointer",
  },
  mainArea: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    backgroundColor: colors.bg,
    overflow: "hidden",
  },
  topBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    flexWrap: "wrap",
    minHeight: "52px",
    paddingBlock: "8px",
    paddingInline: "18px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bg,
    flexShrink: 0,
  },
  topBarLeft: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    minWidth: 0,
    flexWrap: "wrap",
  },
  topBarTime: {
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
  },
  topBarMeta: {
    fontSize: "12px",
    color: colors.textMuted,
  },
  topBarRight: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexShrink: 0,
  },
  segmented: {
    display: "inline-flex",
    alignItems: "center",
    padding: "2px",
    borderRadius: radius.sm,
    backgroundColor: colors.bgSubtle,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
  },
  segBtn: {
    paddingBlock: "4px",
    paddingInline: "9px",
    borderWidth: 0,
    borderRadius: "3px",
    backgroundColor: "transparent",
    color: colors.textMuted,
    fontSize: "12px",
    fontWeight: 500,
    fontFamily: font.sans,
    cursor: "pointer",
  },
  segBtnActive: {
    backgroundColor: colors.bgElevated,
    color: colors.text,
    boxShadow: shadow.sm,
  },
  previewScroll: {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    paddingTop: "36px",
    paddingBottom: "96px",
    paddingInline: {
      default: "48px",
      [NARROW_MEDIA]: "18px",
    },
  },
  pageCanvas: {
    width: "100%",
    maxWidth: "780px",
    marginInline: "auto",
  },
  pageCanvasWide: {
    maxWidth: "1080px",
  },
  pageHeader: {
    marginBottom: "20px",
    paddingBottom: "14px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
  },
  pageIcon: {
    fontSize: "34px",
    lineHeight: 1.15,
    marginBottom: "8px",
  },
  pageTitle: {
    margin: 0,
    fontSize: "30px",
    fontWeight: 700,
    lineHeight: 1.25,
    color: colors.text,
    wordBreak: "break-word",
  },
  diffSummaryBar: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexWrap: "wrap",
    marginTop: "10px",
    fontSize: "12px",
    color: colors.textMuted,
  },
  deletedHeaderLeft: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
  },
  floatingNavWrap: {
    position: "absolute",
    left: "50%",
    bottom: "20px",
    transform: "translateX(-50%)",
    zIndex: 10,
    pointerEvents: "none",
  },
  floatingNavPill: {
    pointerEvents: "auto",
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    paddingBlock: "6px",
    paddingLeft: "14px",
    paddingRight: "8px",
    borderRadius: radius.full,
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    boxShadow: shadow.lg,
    fontSize: "13px",
    fontWeight: 500,
    color: colors.text,
  },
  navIconBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "26px",
    height: "26px",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    color: colors.textMuted,
    cursor: "pointer",
  },
  emptyText: {
    padding: space.lg,
    fontSize: font.sizeSm,
    color: colors.textMuted,
    textAlign: "center",
  },
  lockHint: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    fontSize: font.sizeXs,
    color: colors.textMuted,
  },
  rawCodeBox: {
    margin: 0,
    padding: "14px",
    borderRadius: radius.md,
    backgroundColor: colors.bgSubtle,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.borderSubtle,
    fontFamily: font.mono,
    fontSize: "12px",
    lineHeight: 1.6,
    color: colors.text,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    overflowX: "auto",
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
  return content || "(空内容)";
}

export function NodeHistoryDrawer({
  open,
  onOpenChange,
  node,
  initialVersion,
  readOnly = false,
  onRestored,
}: NodeHistoryDrawerProps) {
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const groupWrapRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const changeRefs = useRef<Map<number, HTMLElement>>(new Map());

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [grouping, setGrouping] = useState<RevisionGroupingMode>("1m");
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [compareMode, setCompareMode] = useState<DiffCompareMode>("prev");
  const [activeChangeIdx, setActiveChangeIdx] = useState(0);

  useEffect(() => {
    if (!groupMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (groupWrapRef.current && !groupWrapRef.current.contains(e.target as Node)) {
        setGroupMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setGroupMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [groupMenuOpen]);

  // Sync native <dialog> showModal() / close() cleanly with controlled `open` prop.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleDialogClose = useCallback(() => {
    if (open) {
      onOpenChange(false);
    }
  }, [onOpenChange, open]);

  const pinnedOnlyQuery = grouping === "bookmarks";

  const revisionsQuery = useInfiniteQuery({
    queryKey: workspaceQueryKeys.revisionsInfinite(node.id, pinnedOnlyQuery),
    queryFn: ({ pageParam }) =>
      fetchNodeRevisions(node.id, {
        limit: PAGE_SIZE + 1,
        beforeVersion: pageParam,
        pinnedOnly: pinnedOnlyQuery,
      }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => {
      if (lastPage.length <= PAGE_SIZE) return undefined;
      return lastPage[PAGE_SIZE - 1]?.version;
    },
    enabled: open,
  });

  const revisions: NodeRevisionDto[] = useMemo(() => {
    const pages = revisionsQuery.data?.pages ?? [];
    const out: NodeRevisionDto[] = [];
    const seen = new Set<string>();
    for (const page of pages) {
      const sliced = page.length > PAGE_SIZE ? page.slice(0, PAGE_SIZE) : page;
      for (const rev of sliced) {
        if (!seen.has(rev.id)) {
          seen.add(rev.id);
          out.push(rev);
        }
      }
    }
    return out;
  }, [revisionsQuery.data]);

  const groups = useMemo(() => groupRevisions(revisions, grouping), [revisions, grouping]);

  useEffect(() => {
    if (!open) {
      setSelectedVersion(null);
      setActiveChangeIdx(0);
      return;
    }
    if (initialVersion != null) {
      setSelectedVersion(initialVersion);
    }
  }, [open, initialVersion]);

  useEffect(() => {
    if (!open || groups.length === 0) return;
    if (selectedVersion === null || !groups.some((g) => g.head.version === selectedVersion)) {
      if (
        selectedVersion !== null &&
        revisions.some((r) => r.version === selectedVersion)
      ) {
        return;
      }
      setSelectedVersion(groups[0]!.head.version);
    }
  }, [open, groups, revisions, selectedVersion]);

  const activeVersion = selectedVersion ?? groups[0]?.head.version ?? null;

  const activeGroup = useMemo(
    () =>
      groups.find(
        (g) =>
          g.head.version === activeVersion ||
          g.revisions.some((r) => r.version === activeVersion),
      ) ?? null,
    [groups, activeVersion],
  );

  // Previous baseline version directly before the selected group (for Notion-style change diff).
  const prevVersionForDiff = useMemo(() => {
    if (activeVersion === null) return null;
    const anchorVersion = activeGroup ? activeGroup.tail.version : activeVersion;
    const idx = revisions.findIndex((r) => r.version === anchorVersion);
    if (idx === -1 || idx + 1 >= revisions.length) return null;
    return revisions[idx + 1]!.version;
  }, [activeVersion, activeGroup, revisions]);

  const detailQuery = useQuery({
    queryKey: workspaceQueryKeys.revision(node.id, activeVersion ?? 0),
    queryFn: () => fetchNodeRevision(node.id, activeVersion!),
    enabled: open && activeVersion !== null,
  });

  const prevDetailQuery = useQuery({
    queryKey: workspaceQueryKeys.revision(node.id, prevVersionForDiff ?? 0),
    queryFn: () => fetchNodeRevision(node.id, prevVersionForDiff!),
    enabled: open && compareMode === "prev" && prevVersionForDiff !== null,
  });

  const pinMutation = useMutation({
    mutationFn: (input: { version: number; isPinned: boolean; pinLabel?: string | null }) =>
      updateNodeRevision(node.id, input.version, {
        isPinned: input.isPinned,
        pinLabel: input.pinLabel,
      }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.revisions(node.id),
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.revisionStats(node.id),
      });
      toast.success(updated.isPinned ? `已添加书签 v${updated.version}` : `已取消书签 v${updated.version}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "更新书签失败");
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (version: number) => restoreNodeRevision(node.id, version),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.revisions(node.id),
      });
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.revisionStats(node.id),
      });
      onRestored(updated);
      toast.success(`已恢复到 v${activeVersion}（当前版本 v${updated.version}）`);
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "恢复版本失败");
    },
  });

  const selectedSummary =
    revisions.find((r) => r.version === activeVersion) ?? activeGroup?.head ?? null;

  const isDoc = node.type === "doc";

  // Compute diff inputs:
  // - compareMode === "prev": compare prevVersion -> activeVersion (what changed in this version!)
  // - compareMode === "current": compare activeVersion -> current live node (what differs from live!)
  // - compareMode === "snapshot": clean rendered snapshot with no diff markup
  const diffPair = useMemo(() => {
    if (!detailQuery.data) return null;
    if (compareMode === "snapshot") {
      return {
        mode: "snapshot" as const,
        beforeTitle: detailQuery.data.title,
        afterTitle: detailQuery.data.title,
        beforeContent: detailQuery.data.content,
        afterContent: detailQuery.data.content,
      };
    }
    if (compareMode === "current") {
      return {
        mode: "current" as const,
        beforeTitle: detailQuery.data.title,
        afterTitle: node.title,
        beforeContent: detailQuery.data.content,
        afterContent: node.content,
      };
    }
    if (prevVersionForDiff === null) {
      return {
        mode: "prev" as const,
        beforeTitle: "",
        afterTitle: detailQuery.data.title,
        beforeContent: "",
        afterContent: detailQuery.data.content,
      };
    }
    if (!prevDetailQuery.data) return null;
    return {
      mode: "prev" as const,
      beforeTitle: prevDetailQuery.data.title,
      afterTitle: detailQuery.data.title,
      beforeContent: prevDetailQuery.data.content,
      afterContent: detailQuery.data.content,
    };
  }, [compareMode, detailQuery.data, node.content, node.title, prevDetailQuery.data, prevVersionForDiff]);

  const markdownDiff = useMemo(() => {
    if (!isDoc || !diffPair) return null;
    if (diffPair.mode === "snapshot") {
      const blocks = parseMarkdownBlocks(diffPair.afterContent);
      return {
        items: blocks.map((block) => ({ kind: "equal" as const, block })),
        changeIndices: [] as number[],
        addedCount: 0,
        deletedCount: 0,
        modifiedCount: 0,
        coarse: false,
        identical: true,
      };
    }
    return computeMarkdownBlockDiff(diffPair.beforeContent, diffPair.afterContent);
  }, [isDoc, diffPair]);

  const rawTextDiff = useMemo(() => {
    if (isDoc || !diffPair || diffPair.mode === "snapshot") return null;
    const beforeFormatted = formatSnapshotContent(node.type, diffPair.beforeContent);
    const afterFormatted = formatSnapshotContent(node.type, diffPair.afterContent);
    return computeTextDiff(beforeFormatted, afterFormatted, { contextLines: 3 });
  }, [isDoc, diffPair, node.type]);

  const titleDiff = useMemo(() => {
    if (!diffPair || diffPair.mode === "snapshot") return null;
    if (!diffPair.beforeTitle || diffPair.beforeTitle === diffPair.afterTitle) return null;
    return computeInlineDiff(diffPair.beforeTitle, diffPair.afterTitle);
  }, [diffPair]);

  const totalChanges = isDoc
    ? (markdownDiff?.changeIndices.length ?? 0)
    : (rawTextDiff?.hunks.length ?? 0);

  useEffect(() => {
    setActiveChangeIdx(0);
    changeRefs.current.clear();
  }, [activeVersion, compareMode]);

  const jumpToChange = useCallback(
    (nextIndex: number) => {
      if (totalChanges <= 0) return;
      const wrapped = ((nextIndex % totalChanges) + totalChanges) % totalChanges;
      setActiveChangeIdx(wrapped);
      const targetEl = changeRefs.current.get(wrapped);
      targetEl?.scrollIntoView({ behavior: "smooth", block: "center" });
    },
    [totalChanges],
  );

  // Keyboard shortcuts Alt+Up / Alt+Down for stepping through changes.
  useEffect(() => {
    if (!open || totalChanges <= 0) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowDown") {
        e.preventDefault();
        jumpToChange(activeChangeIdx + 1);
      } else if (e.altKey && e.key === "ArrowUp") {
        e.preventDefault();
        jumpToChange(activeChangeIdx - 1);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, totalChanges, activeChangeIdx, jumpToChange]);

  const activeGroupingLabel =
    GROUPING_OPTIONS.find((opt) => opt.id === grouping)?.label ?? "1 分钟";

  const isWide = Boolean(node.appearance?.fullWidth);

  const isLoadingPreview =
    detailQuery.isLoading ||
    (compareMode === "prev" && prevVersionForDiff !== null && prevDetailQuery.isLoading);

  const canModify = !readOnly && !node.isLocked;

  return (
    <dialog
      ref={dialogRef}
      className="merak-history-dialog"
      aria-labelledby={titleId}
      onClose={handleDialogClose}
    >
      <div
        {...stylex.props(styles.shell, !sidebarOpen && styles.shellSidebarCollapsed)}
      >
        {sidebarOpen ? (
          <aside {...stylex.props(styles.sidebar)} aria-label="版本历史列表">
            <div {...stylex.props(styles.sidebarHeader)}>
              <div {...stylex.props(styles.sidebarTitleRow)}>
                <div {...stylex.props(styles.sidebarHeadingWrap)}>
                  <span {...stylex.props(styles.sidebarEyebrow)}>版本历史</span>
                  <h1 id={titleId} {...stylex.props(styles.sidebarDocTitle)}>
                    {node.title}
                  </h1>
                </div>
                <button
                  type="button"
                  aria-label="收起历史侧栏"
                  onClick={() => setSidebarOpen(false)}
                  {...stylex.props(styles.iconBtn)}
                >
                  <PanelLeftClose size={16} aria-hidden="true" />
                </button>
              </div>

              <div ref={groupWrapRef} {...stylex.props(styles.groupWrap)}>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={groupMenuOpen}
                  onClick={() => setGroupMenuOpen((prev) => !prev)}
                  {...stylex.props(styles.groupTrigger)}
                >
                  <span>分组方式 {activeGroupingLabel}</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
                {groupMenuOpen ? (
                  <div
                    role="menu"
                    aria-label="按分组方式展示更改"
                    {...stylex.props(styles.groupPopover)}
                  >
                    <div {...stylex.props(styles.groupPopoverTitle)}>按分组方式展示更改</div>
                    {GROUPING_OPTIONS.map((option) => {
                      const active = grouping === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            setGrouping(option.id);
                            setGroupMenuOpen(false);
                          }}
                          {...stylex.props(styles.groupOption, active && styles.groupOptionActive)}
                        >
                          <span>{option.label}</span>
                          {active ? <Check size={14} aria-hidden="true" /> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>

            <div {...stylex.props(styles.listScroll)}>
              {revisionsQuery.isLoading ? (
                <div {...stylex.props(styles.emptyText)}>正在加载版本历史…</div>
              ) : groups.length === 0 ? (
                <div {...stylex.props(styles.emptyText)}>
                  {grouping === "bookmarks"
                    ? "暂无书签版本。点击任意版本的书签图标可永久固定。"
                    : "暂无历史版本记录。"}
                </div>
              ) : (
                <>
                  {groups.map((group) => {
                    const rev = group.head;
                    const isSelected = activeGroup?.id === group.id;
                    const isCurrent = rev.version === node.version;
                    const isPinned = Boolean(rev.isPinned);

                    return (
                      <div
                        key={group.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedVersion(rev.version)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedVersion(rev.version);
                          }
                        }}
                        {...stylex.props(styles.revRow, isSelected && styles.revRowActive)}
                      >
                        <div {...stylex.props(styles.revRowMain)}>
                          <div
                            {...stylex.props(styles.revTimeLine)}
                            title={formatFullTimestamp(group.timestamp)}
                          >
                            <span>{formatNotionTimestamp(group.timestamp)}</span>
                            {isCurrent ? <Badge tone="accent">当前</Badge> : null}
                          </div>

                          {isPinned && rev.pinLabel ? (
                            <span {...stylex.props(styles.revPinTag)}>
                              <Bookmark size={11} aria-hidden="true" />
                              <span>{rev.pinLabel}</span>
                            </span>
                          ) : null}

                          <div {...stylex.props(styles.revActorsLine)}>
                            {group.actors.map((actor) => (
                              <span
                                key={`${actor.actorType}:${actor.id}`}
                                {...stylex.props(styles.revActorChip)}
                              >
                                {actor.actorType === "agent" ? (
                                  <Bot size={11} aria-hidden="true" style={{ color: actor.color }} />
                                ) : (
                                  <span
                                    aria-hidden="true"
                                    {...stylex.props(styles.actorDot)}
                                    style={{ backgroundColor: actor.color }}
                                  />
                                )}
                                <span>{actor.name}</span>
                              </span>
                            ))}
                          </div>

                          <div {...stylex.props(styles.revMetaLine)}>
                            v{rev.version}
                            {group.revisions.length > 1
                              ? ` · 合并 ${group.revisions.length} 个版本`
                              : group.totalEdits > 1
                                ? ` · ${group.totalEdits} 次编辑`
                                : ""}
                            {rev.summary && rev.summary !== "update" ? ` · ${rev.summary}` : ""}
                          </div>
                        </div>

                        <div {...stylex.props(styles.revRowActions)}>
                          {canModify ? (
                            <button
                              type="button"
                              aria-label={isPinned ? "取消书签" : "添加为书签版本"}
                              title={isPinned ? "取消书签" : "添加为书签版本"}
                              onClick={(e) => {
                                e.stopPropagation();
                                pinMutation.mutate({
                                  version: rev.version,
                                  isPinned: !isPinned,
                                });
                              }}
                              {...stylex.props(
                                styles.bookmarkBtn,
                                isPinned && styles.bookmarkBtnPinned,
                              )}
                            >
                              <Bookmark
                                size={13}
                                fill={isPinned ? "currentColor" : "none"}
                                aria-hidden="true"
                              />
                            </button>
                          ) : isPinned ? (
                            <span {...stylex.props(styles.bookmarkBtn, styles.bookmarkBtnPinned)}>
                              <Bookmark size={13} fill="currentColor" aria-hidden="true" />
                            </span>
                          ) : null}
                          {isSelected ? (
                            <ChevronRight size={14} aria-hidden="true" style={{ opacity: 0.7 }} />
                          ) : null}
                        </div>
                      </div>
                    );
                  })}

                  {revisionsQuery.hasNextPage ? (
                    <button
                      type="button"
                      disabled={revisionsQuery.isFetchingNextPage}
                      onClick={() => void revisionsQuery.fetchNextPage()}
                      {...stylex.props(styles.loadMoreBtn)}
                    >
                      {revisionsQuery.isFetchingNextPage ? "正在加载…" : "加载更早版本"}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </aside>
        ) : null}

        <main {...stylex.props(styles.mainArea)}>
          <div {...stylex.props(styles.topBar)}>
            <div {...stylex.props(styles.topBarLeft)}>
              {!sidebarOpen ? (
                <button
                  type="button"
                  aria-label="展开历史侧栏"
                  onClick={() => setSidebarOpen(true)}
                  {...stylex.props(styles.iconBtn)}
                >
                  <PanelLeftOpen size={16} aria-hidden="true" />
                </button>
              ) : null}
              {!sidebarOpen ? (
                <h1 id={titleId} {...stylex.props(styles.topBarTime)} style={{ margin: 0 }}>
                  {node.title}
                </h1>
              ) : null}
              {selectedSummary ? (
                <>
                  <span
                    {...stylex.props(styles.topBarTime)}
                    title={formatFullTimestamp(
                      selectedSummary.updatedAt ?? selectedSummary.createdAt,
                    )}
                  >
                    {formatNotionTimestamp(
                      selectedSummary.updatedAt ?? selectedSummary.createdAt,
                    )}
                  </span>
                  {selectedSummary.version === node.version ? (
                    <Badge tone="neutral">当前版本</Badge>
                  ) : (
                    <Badge tone="neutral">v{selectedSummary.version}</Badge>
                  )}
                  {selectedSummary.contentBytes !== undefined ? (
                    <span {...stylex.props(styles.topBarMeta)}>
                      {formatBytes(selectedSummary.contentBytes)}
                      {selectedSummary.storedBytes !== undefined &&
                      selectedSummary.storedBytes < selectedSummary.contentBytes
                        ? ` (压缩存储 ${formatBytes(selectedSummary.storedBytes)})`
                        : ""}
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>

            <div {...stylex.props(styles.topBarRight)}>
              <div {...stylex.props(styles.segmented)} role="group" aria-label="对比显示模式">
                <button
                  type="button"
                  onClick={() => setCompareMode("prev")}
                  {...stylex.props(
                    styles.segBtn,
                    compareMode === "prev" && styles.segBtnActive,
                  )}
                >
                  本次更改
                </button>
                <button
                  type="button"
                  onClick={() => setCompareMode("current")}
                  {...stylex.props(
                    styles.segBtn,
                    compareMode === "current" && styles.segBtnActive,
                  )}
                >
                  对比当前
                </button>
                <button
                  type="button"
                  onClick={() => setCompareMode("snapshot")}
                  {...stylex.props(
                    styles.segBtn,
                    compareMode === "snapshot" && styles.segBtnActive,
                  )}
                >
                  纯快照
                </button>
              </div>

              {node.isLocked ? (
                <span {...stylex.props(styles.lockHint)}>
                  <Lock size={13} aria-hidden="true" />
                  <span>解锁后可恢复</span>
                </span>
              ) : !readOnly && selectedSummary ? (
                <Button
                  type="button"
                  data-variant="solid"
                  disabled={
                    selectedSummary.version === node.version || restoreMutation.isPending
                  }
                  onClick={() => restoreMutation.mutate(selectedSummary.version)}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  <span>
                    {restoreMutation.isPending
                      ? "正在恢复…"
                      : selectedSummary.version === node.version
                        ? "当前版本"
                        : "开始恢复"}
                  </span>
                </Button>
              ) : null}

              <button
                type="button"
                aria-label="关闭版本历史"
                onClick={() => onOpenChange(false)}
                {...stylex.props(styles.iconBtn)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div {...stylex.props(styles.previewScroll)}>
            <div {...stylex.props(styles.pageCanvas, isWide && styles.pageCanvasWide)}>
              {!selectedSummary ? (
                <div {...stylex.props(styles.emptyText)}>请选择左侧的历史版本进行预览。</div>
              ) : isLoadingPreview ? (
                <div {...stylex.props(styles.emptyText)}>正在加载版本快照与差异…</div>
              ) : detailQuery.isError ? (
                <div {...stylex.props(styles.emptyText)}>加载版本内容失败，请重试。</div>
              ) : (
                <>
                  <header {...stylex.props(styles.pageHeader)}>
                    {node.icon ? (
                      <div {...stylex.props(styles.pageIcon)} aria-hidden="true">
                        {node.icon}
                      </div>
                    ) : null}
                    <h2 {...stylex.props(styles.pageTitle)}>
                      {titleDiff
                        ? renderInlineDiffSpans(titleDiff)
                        : (detailQuery.data?.title ?? selectedSummary.title)}
                    </h2>
                    {compareMode !== "snapshot" ? (
                      <div {...stylex.props(styles.diffSummaryBar)}>
                        {compareMode === "prev" ? (
                          <span>
                            {prevVersionForDiff !== null
                              ? `对比 v${prevVersionForDiff} → v${selectedSummary.version}`
                              : `初始版本 v${selectedSummary.version}`}
                          </span>
                        ) : (
                          <span>
                            对比 v{selectedSummary.version} → 当前版本 v{node.version}
                          </span>
                        )}
                        {isDoc && markdownDiff ? (
                          markdownDiff.identical ? (
                            <span>· 正文无变化</span>
                          ) : (
                            <>
                              {markdownDiff.addedCount > 0 ? (
                                <span style={{ color: "#4e94ec" }}>
                                  +{markdownDiff.addedCount} 新增
                                </span>
                              ) : null}
                              {markdownDiff.modifiedCount > 0 ? (
                                <span style={{ color: "#4e94ec" }}>
                                  ~{markdownDiff.modifiedCount} 修改
                                </span>
                              ) : null}
                              {markdownDiff.deletedCount > 0 ? (
                                <span style={{ color: "#e16259" }}>
                                  -{markdownDiff.deletedCount} 删除
                                </span>
                              ) : null}
                            </>
                          )
                        ) : rawTextDiff ? (
                          rawTextDiff.identical ? (
                            <span>· 内容无变化</span>
                          ) : (
                            <>
                              <span style={{ color: "#4dab9a" }}>+{rawTextDiff.additions} 行</span>
                              <span style={{ color: "#e16259" }}>-{rawTextDiff.deletions} 行</span>
                              {rawTextDiff.coarse ? <span>· 大文档已启用分段近似对比</span> : null}
                            </>
                          )
                        ) : null}
                      </div>
                    ) : null}
                  </header>

                  {isDoc && markdownDiff ? (
                    <article className="merak-history-prose">
                      {markdownDiff.items.length === 0 ? (
                        <div {...stylex.props(styles.emptyText)}>(空白文档)</div>
                      ) : (
                        (() => {
                          let changeCounter = -1;
                          return markdownDiff.items.map((item, idx) => {
                            if (item.kind === "equal") {
                              return (
                                <div key={`eq_${idx}`}>
                                  {renderMarkdownBlock(item.block)}
                                </div>
                              );
                            }
                            changeCounter += 1;
                            const myChangeIdx = changeCounter;
                            const isActive = myChangeIdx === activeChangeIdx;

                            if (item.kind === "deleted") {
                              return (
                                <details
                                  key={`del_${idx}`}
                                  open
                                  className="merak-diff-deleted"
                                  data-active-change={isActive ? "true" : undefined}
                                  ref={(el) => {
                                    if (el) changeRefs.current.set(myChangeIdx, el);
                                    else changeRefs.current.delete(myChangeIdx);
                                  }}
                                >
                                  <summary>
                                    <span {...stylex.props(styles.deletedHeaderLeft)}>
                                      <XCircle size={13} aria-hidden="true" />
                                      <span>
                                        已删除的内容
                                        {item.blocks.length > 1
                                          ? ` (${item.blocks.length} 项)`
                                          : ""}
                                      </span>
                                    </span>
                                    <ChevronUp
                                      size={14}
                                      className="merak-diff-deleted-chevron"
                                      aria-hidden="true"
                                    />
                                  </summary>
                                  <div className="merak-diff-deleted-body">
                                    {item.blocks.map((b, bi) => (
                                      <div key={bi}>{renderMarkdownBlock(b)}</div>
                                    ))}
                                  </div>
                                </details>
                              );
                            }

                            if (item.kind === "modified") {
                              return (
                                <div
                                  key={`mod_${idx}`}
                                  className="merak-diff-modified"
                                  data-active-change={isActive ? "true" : undefined}
                                  ref={(el) => {
                                    if (el) changeRefs.current.set(myChangeIdx, el);
                                    else changeRefs.current.delete(myChangeIdx);
                                  }}
                                >
                                  {renderMarkdownBlock(
                                    item.after,
                                    renderInlineDiffSpans(item.inlineDiff),
                                  )}
                                </div>
                              );
                            }

                            return (
                              <div
                                key={`ins_${idx}`}
                                className="merak-diff-inserted"
                                data-active-change={isActive ? "true" : undefined}
                                ref={(el) => {
                                  if (el) changeRefs.current.set(myChangeIdx, el);
                                  else changeRefs.current.delete(myChangeIdx);
                                }}
                              >
                                {renderMarkdownBlock(item.block)}
                              </div>
                            );
                          });
                        })()
                      )}
                    </article>
                  ) : compareMode !== "snapshot" && rawTextDiff ? (
                    rawTextDiff.identical ? (
                      <pre {...stylex.props(styles.rawCodeBox)}>
                        {formatSnapshotContent(node.type, detailQuery.data?.content ?? "")}
                      </pre>
                    ) : (
                      <div
                        style={{
                          borderRadius: "8px",
                          overflow: "hidden",
                          border: "1px solid rgba(127, 127, 127, 0.2)",
                        }}
                      >
                        {rawTextDiff.ops.length > MAX_FULL_RAW_DIFF_LINES ? (
                          <div
                            style={{
                              padding: "8px 12px",
                              fontSize: "12px",
                              opacity: 0.72,
                              borderBottom: "1px solid rgba(127, 127, 127, 0.18)",
                            }}
                          >
                            文件超过 {MAX_FULL_RAW_DIFF_LINES} 行，仅展示变更代码块（±3 行上下文）。
                          </div>
                        ) : null}
                        {rawTextDiff.hunks.map((hunk, hi) => (
                          <div
                            key={hi}
                            ref={(el) => {
                              if (el) changeRefs.current.set(hi, el);
                              else changeRefs.current.delete(hi);
                            }}
                          >
                            <div className="merak-raw-diff-line" data-kind="hunk">
                              <span />
                              <span />
                              <span>@@</span>
                              <span>
                                -{hunk.beforeStart},{hunk.beforeCount} +{hunk.afterStart},
                                {hunk.afterCount} @@
                              </span>
                            </div>
                            {hunk.ops.map((op, oi) => (
                              <div
                                key={oi}
                                className="merak-raw-diff-line"
                                data-kind={op.kind}
                              >
                                <span className="merak-raw-diff-num">
                                  {op.beforeLine ?? ""}
                                </span>
                                <span className="merak-raw-diff-num">
                                  {op.afterLine ?? ""}
                                </span>
                                <span>
                                  {op.kind === "insert"
                                    ? "+"
                                    : op.kind === "delete"
                                      ? "-"
                                      : " "}
                                </span>
                                <span>{op.line}</span>
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    )
                  ) : (
                    <pre {...stylex.props(styles.rawCodeBox)}>
                      {formatSnapshotContent(node.type, detailQuery.data?.content ?? "")}
                    </pre>
                  )}
                </>
              )}
            </div>
          </div>

          {compareMode !== "snapshot" && totalChanges > 0 ? (
            <div {...stylex.props(styles.floatingNavWrap)}>
              <div {...stylex.props(styles.floatingNavPill)} role="region" aria-label="更改导航">
                <span>
                  {activeChangeIdx + 1} / {totalChanges} 项更改
                </span>
                <button
                  type="button"
                  aria-label="上一项更改"
                  title="上一项更改 (Alt+↑)"
                  onClick={() => jumpToChange(activeChangeIdx - 1)}
                  {...stylex.props(styles.navIconBtn)}
                >
                  <ChevronUp size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="下一项更改"
                  title="下一项更改 (Alt+↓)"
                  onClick={() => jumpToChange(activeChangeIdx + 1)}
                  {...stylex.props(styles.navIconBtn)}
                >
                  <ChevronDown size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
        </main>
      </div>
    </dialog>
  );
}

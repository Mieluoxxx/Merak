import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type { NodeDetailDto, NodeTreeItemDto, NodeType } from "@merak/shared";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Field,
  FieldLabel,
  Inline,
  Input,
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
  Stack,
  Tree,
  TreeGroup,
  TreeItem,
  TreeItemIndicator,
  TreeItemLabel,
  toast,
} from "@merak/ui";
import { colors, font, radius, shadow, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Blocks,
  ChevronDown,
  CornerDownRight,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GripVertical,
  MoreHorizontal,
  Network,
  PenTool,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  createNode,
  deleteNode,
  fetchNode,
  fetchSpaceTree,
  moveNode,
  updateNode,
  workspaceQueryKeys,
} from "../features/api/workspace-api.js";
import { buildWorkspaceHref, isModifiedClick } from "../lib/preferences.js";
import {
  buildNodeTree,
  computeMovePlan,
  computeMoveToRootEndPlan,
  getAncestorIds,
  getDescendantIds,
  indexTreeById,
  isDescendant,
  type DropIntent,
} from "./tree-utils.js";

const ROOT_DROP_ID = "__merak_tree_root_end__";
const AUTO_EXPAND_HOVER_MS = 550;
const OUTDENT_STEP_PX = 20;

export interface NodeTreeProps {
  spaceId: string;
  nodes?: NodeTreeItemDto[];
  selectedNodeId?: string | null;
  readOnly?: boolean;
  showRootCreateButton?: boolean;
  onSelectNode: (nodeId: string, spaceId: string) => void;
  onNodeCreated?: (node: NodeDetailDto) => void;
  onNodeDeleted?: (nodeId: string, spaceId: string) => void;
}

const DEFAULT_TITLES: Record<NodeType, string> = {
  doc: "Untitled Page",
  excalidraw: "Untitled Whiteboard",
  html: "Untitled HTML Artifact",
  canvas: "Untitled Canvas",
  folder: "Untitled Folder",
};

const TREE_EXPANDED_KEY_PREFIX = "merak:tree-expanded:";

function loadExpandedIds(spaceId: string): string[] {
  if (!spaceId || typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(`${TREE_EXPANDED_KEY_PREFIX}${spaceId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function saveExpandedIds(spaceId: string, ids: readonly string[]): void {
  if (!spaceId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${TREE_EXPANDED_KEY_PREFIX}${spaceId}`, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors in restricted browsing modes.
  }
}

const styles = stylex.create({
  wrapper: {
    display: "flex",
    flexDirection: "column",
    gap: space.xxs,
  },
  treeRoot: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    outline: "none",
  },
  group: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    marginTop: "3px",
    marginBottom: "2px",
    paddingLeft: space.sm,
    marginLeft: "14px",
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: colors.borderSubtle,
  },
  rowShell: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space.xxs,
    minHeight: "30px",
    borderRadius: "8px",
    paddingBlock: "3px",
    paddingInline: "8px",
    color: colors.textMuted,
    fontSize: font.sizeSm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    transition: "background-color 150ms ease",
  },
  rowSelected: {
    backgroundColor: {
      default: colors.bgActive,
      ":hover": colors.bgActive,
    },
    color: colors.text,
    fontWeight: 500,
  },
  rowDragging: {
    opacity: 0.35,
  },
  rowDropInside: {
    backgroundColor: colors.accentSubtle,
    boxShadow: `inset 0 0 0 1.5px ${colors.accent}`,
    color: colors.text,
  },
  rowDropInsideParentHint: {
    backgroundColor: colors.accentSubtle,
  },
  rowInvalidTarget: {
    opacity: 0.4,
  },
  dropLine: {
    position: "absolute",
    right: "6px",
    height: "2.5px",
    borderRadius: "9999px",
    backgroundColor: colors.accent,
    pointerEvents: "none",
    zIndex: 5,
  },
  dropLineBefore: {
    top: "-2.5px",
    left: "6px",
  },
  dropLineAfter: {
    bottom: "-2.5px",
    left: "6px",
  },
  dropLineInsideFirst: {
    bottom: "-2.5px",
    left: "28px",
  },
  dropLineDot: {
    position: "absolute",
    left: "-3.5px",
    top: "50%",
    transform: "translateY(-50%)",
    width: "8px",
    height: "8px",
    borderRadius: "9999px",
    backgroundColor: colors.accent,
    boxShadow: `0 0 0 2px ${colors.bgSubtle}`,
  },
  nestBadge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "3px",
    height: "18px",
    paddingInline: "6px",
    borderRadius: "9999px",
    backgroundColor: colors.accent,
    color: colors.accentText,
    fontSize: "10.5px",
    fontWeight: 600,
    lineHeight: 1,
    flexShrink: 0,
    pointerEvents: "none",
  },
  rootDropZone: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "26px",
    marginTop: "4px",
    paddingInline: space.sm,
    borderRadius: radius.sm,
    borderWidth: "1px",
    borderStyle: "dashed",
    borderColor: colors.border,
    color: colors.textSubtle,
    fontSize: font.sizeXs,
    transition: "background-color 120ms ease, border-color 120ms ease, color 120ms ease",
  },
  rootDropZoneActive: {
    borderStyle: "solid",
    borderColor: colors.accent,
    backgroundColor: colors.accentSubtle,
    color: colors.accent,
    fontWeight: 500,
  },
  overlayIntentBadge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "3px",
    marginLeft: "4px",
    paddingBlock: "2px",
    paddingInline: "6px",
    borderRadius: "9999px",
    backgroundColor: colors.accentSubtle,
    color: colors.accent,
    fontSize: "11px",
    fontWeight: 600,
    lineHeight: 1.1,
    whiteSpace: "nowrap",
  },
  dragHandle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "16px",
    height: "20px",
    color: colors.textSubtle,
    cursor: "grab",
    flexShrink: 0,
    backgroundColor: "transparent",
    borderWidth: 0,
    borderStyle: "none",
    padding: 0,
  },
  indicator: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "18px",
    flexShrink: 0,
    color: colors.textSubtle,
    cursor: "pointer",
    transition: "rotate 150ms ease",
  },
  indicatorSpacer: {
    display: "inline-block",
    width: "18px",
    height: "18px",
    flexShrink: 0,
  },
  label: {
    display: "flex",
    alignItems: "center",
    gap: space.xs,
    minWidth: 0,
    flex: "1 1 auto",
    height: "24px",
    paddingBlock: 0,
    paddingInline: 0,
    borderRadius: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": "transparent",
    },
    cursor: "pointer",
    userSelect: "none",
  },
  labelLink: {
    display: "flex",
    alignItems: "center",
    gap: space.xs,
    minWidth: 0,
    flex: "1 1 auto",
    height: "100%",
    color: "inherit",
    textDecoration: "none",
  },
  labelText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  nodeIcon: {
    flexShrink: 0,
    color: colors.textSubtle,
  },
  rowActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
  },
  iconButton: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "22px",
    height: "22px",
    borderRadius: radius.sm,
    borderWidth: 0,
    borderStyle: "none",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgActive,
    },
    boxShadow: "none",
    color: colors.textSubtle,
    cursor: "pointer",
    padding: 0,
  },
  emptyHint: {
    paddingLeft: "28px",
    paddingRight: space.sm,
    paddingBlock: "4px",
    fontSize: font.sizeXs,
    color: colors.textSubtle,
  },
  overlayCard: {
    display: "inline-flex",
    alignItems: "center",
    gap: space.xs,
    paddingBlock: space.xs,
    paddingInline: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.accent,
    boxShadow: shadow.md,
    color: colors.text,
    fontSize: font.sizeSm,
    fontWeight: 500,
  },
  dialogContent: {
    width: "min(400px, calc(100dvw - 24px))",
    maxWidth: "calc(100dvw - 24px)",
  },
  emptyFolderHint: {
    paddingTop: "3px",
    paddingBottom: "3px",
    paddingLeft: "24px",
    paddingRight: "8px",
    fontSize: font.sizeXs,
    color: colors.textSubtle,
    userSelect: "none",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space.md,
    marginTop: space.md,
  },
});

function NodeTypeIcon({
  type,
  expanded = false,
}: {
  type: NodeType;
  expanded?: boolean;
}) {
  switch (type) {
    case "folder":
      return expanded ? (
        <FolderOpen size={14} {...stylex.props(styles.nodeIcon)} />
      ) : (
        <Folder size={14} {...stylex.props(styles.nodeIcon)} />
      );
    case "excalidraw":
      return <PenTool size={14} {...stylex.props(styles.nodeIcon)} />;
    case "html":
      return <Blocks size={14} {...stylex.props(styles.nodeIcon)} />;
    case "canvas":
      return <Network size={14} {...stylex.props(styles.nodeIcon)} />;
    default:
      return <FileText size={14} {...stylex.props(styles.nodeIcon)} />;
  }
}

function RootDropZone({
  isNestedDrag,
  isOver,
}: {
  isNestedDrag: boolean;
  isOver: boolean;
}) {
  const { setNodeRef } = useDroppable({
    id: ROOT_DROP_ID,
  });

  return (
    <div
      ref={setNodeRef}
      data-merak-tree-root-drop="true"
      {...stylex.props(styles.rootDropZone, isOver && styles.rootDropZoneActive)}
    >
      {isNestedDrag ? "Drop here for top level" : "Drop here to move to bottom"}
    </div>
  );
}

interface SortableTreeBranchProps {
  node: NodeTreeItemDto;
  selectedNodeId: string | null;
  readOnly: boolean;
  expandedSet: ReadonlySet<string>;
  activeDragId: string | null;
  overNodeId: string | null;
  dropIntent: DropIntent | null;
  invalidDropIds: ReadonlySet<string>;
  onSelect: (nodeId: string) => void;
  onPrefetch?: (nodeId: string) => void;
  onToggleExpand: (nodeId: string) => void;
  onCreateChild: (parentId: string, type: NodeType) => void;
  onStartRename: (node: NodeTreeItemDto) => void;
  onStartDelete: (node: NodeTreeItemDto) => void;
}

function SortableTreeBranch({
  node,
  selectedNodeId,
  readOnly,
  expandedSet,
  activeDragId,
  overNodeId,
  dropIntent,
  invalidDropIds,
  onSelect,
  onPrefetch,
  onToggleExpand,
  onCreateChild,
  onStartRename,
  onStartDelete,
}: SortableTreeBranchProps) {
  const isFolder = node.type === "folder";
  const hasChildren = node.children.length > 0;
  const isBranch = hasChildren || isFolder;
  const isExpanded = expandedSet.has(node.id);
  const isSelected = selectedNodeId === node.id;
  const isAnyDragging = activeDragId !== null;
  const isInvalidTarget = isAnyDragging && invalidDropIds.has(node.id);
  const isOver = overNodeId === node.id && !isInvalidTarget && activeDragId !== node.id;

  const {
    attributes,
    listeners,
    setNodeRef: setDraggableRef,
    isDragging,
  } = useDraggable({
    id: node.id,
    disabled: readOnly,
  });

  const { setNodeRef: setDroppableRef } = useDroppable({
    id: node.id,
    disabled: readOnly || isInvalidTarget,
  });

  const setRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      setDraggableRef(el);
      setDroppableRef(el);
    },
    [setDraggableRef, setDroppableRef],
  );

  return (
    <TreeItem value={node.id} branch={isBranch} label={node.title}>
      <div
        ref={setRowRef}
        data-node-id={node.id}
        data-merak-tree-row="true"
        data-drop-intent={isOver && dropIntent ? dropIntent : undefined}
        {...(!readOnly ? listeners : {})}
        {...stylex.props(
          styles.rowShell,
          isSelected && styles.rowSelected,
          isDragging && styles.rowDragging,
          isInvalidTarget && styles.rowInvalidTarget,
          isOver && dropIntent === "inside" && styles.rowDropInside,
          isOver && dropIntent === "inside-first" && styles.rowDropInsideParentHint,
        )}
      >
        {isOver && dropIntent === "before" ? (
          <div aria-hidden="true" {...stylex.props(styles.dropLine, styles.dropLineBefore)}>
            <span {...stylex.props(styles.dropLineDot)} />
          </div>
        ) : null}

        {isOver && dropIntent === "after" ? (
          <div aria-hidden="true" {...stylex.props(styles.dropLine, styles.dropLineAfter)}>
            <span {...stylex.props(styles.dropLineDot)} />
          </div>
        ) : null}

        {isOver && dropIntent === "inside-first" ? (
          <div aria-hidden="true" {...stylex.props(styles.dropLine, styles.dropLineInsideFirst)}>
            <span {...stylex.props(styles.dropLineDot)} />
          </div>
        ) : null}

        {!readOnly ? (
          <button
            type="button"
            aria-label={`Drag ${node.title}`}
            {...attributes}
            {...stylex.props(styles.dragHandle)}
          >
            <GripVertical size={12} />
          </button>
        ) : null}

        {isBranch ? (
          <TreeItemIndicator
            onPointerDown={(event) => event.stopPropagation()}
            {...stylex.props(styles.indicator)}
          >
            <ChevronDown size={13} />
          </TreeItemIndicator>
        ) : (
          <span {...stylex.props(styles.indicatorSpacer)} />
        )}

        <TreeItemLabel
          onMouseEnter={onPrefetch ? () => onPrefetch(node.id) : undefined}
          {...stylex.props(styles.label)}
        >
          <a
            href={buildWorkspaceHref({
              activeView: "workspace",
              activeSpaceId: node.spaceId,
              selectedNodeId: node.id,
            })}
            draggable={false}
            aria-current={isSelected ? "page" : undefined}
            onClick={(event) => {
              if (isModifiedClick(event)) {
                event.stopPropagation();
                return;
              }
              event.preventDefault();
              onSelect(node.id);
              if (isFolder) {
                onToggleExpand(node.id);
              }
            }}
            {...stylex.props(styles.labelLink)}
          >
            <NodeTypeIcon type={node.type} expanded={isExpanded} />
            <span title={node.title} {...stylex.props(styles.labelText)}>
              {node.title}
            </span>
          </a>
        </TreeItemLabel>

        {isOver && dropIntent === "inside" ? (
          <span {...stylex.props(styles.nestBadge)}>
            <CornerDownRight size={10} aria-hidden="true" />
            <span>Child</span>
          </span>
        ) : !readOnly && !isAnyDragging ? (
          <div
            onPointerDown={(event) => event.stopPropagation()}
            {...stylex.props(styles.rowActions)}
          >
          <Menu>
            <MenuTrigger
              data-variant="ghost"
              data-merak-sidebar-action="true"
              aria-label={`Create child under ${node.title}`}
              onClick={(event) => event.stopPropagation()}
              {...stylex.props(styles.iconButton)}
            >
              <Plus size={13} />
            </MenuTrigger>
            <MenuContent align="end" sideOffset={4}>
              <MenuGroup>
                <MenuGroupLabel>New Child Asset</MenuGroupLabel>
                <MenuItem
                  value={`create:${node.id}:folder`}
                  onSelect={() => onCreateChild(node.id, "folder")}
                >
                  <MenuItemIcon>
                    <FolderPlus size={13} />
                  </MenuItemIcon>
                  <span>Subfolder</span>
                </MenuItem>
                <MenuItem
                  value={`create:${node.id}:doc`}
                  onSelect={() => onCreateChild(node.id, "doc")}
                >
                  <MenuItemIcon>
                    <FileText size={13} />
                  </MenuItemIcon>
                  <span>Markdown Page</span>
                </MenuItem>
                <MenuItem
                  value={`create:${node.id}:excalidraw`}
                  onSelect={() => onCreateChild(node.id, "excalidraw")}
                >
                  <MenuItemIcon>
                    <PenTool size={13} />
                  </MenuItemIcon>
                  <span>Excalidraw Whiteboard</span>
                </MenuItem>
                <MenuItem
                  value={`create:${node.id}:html`}
                  onSelect={() => onCreateChild(node.id, "html")}
                >
                  <MenuItemIcon>
                    <Blocks size={13} />
                  </MenuItemIcon>
                  <span>HTML Artifact</span>
                </MenuItem>
                <MenuItem
                  value={`create:${node.id}:canvas`}
                  onSelect={() => onCreateChild(node.id, "canvas")}
                >
                  <MenuItemIcon>
                    <Network size={13} />
                  </MenuItemIcon>
                  <span>Infinite Canvas</span>
                </MenuItem>
              </MenuGroup>
            </MenuContent>
          </Menu>

          <Menu>
            <MenuTrigger
              data-variant="ghost"
              data-merak-sidebar-action="true"
              aria-label={`More actions for ${node.title}`}
              onClick={(event) => event.stopPropagation()}
              {...stylex.props(styles.iconButton)}
            >
              <MoreHorizontal size={13} />
            </MenuTrigger>
            <MenuContent align="end" sideOffset={4}>
              <MenuItem
                value={`rename:${node.id}`}
                onSelect={() => onStartRename(node)}
              >
                <MenuItemIcon>
                  <Pencil size={13} />
                </MenuItemIcon>
                <span>Rename</span>
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                value={`delete:${node.id}`}
                destructive
                onSelect={() => onStartDelete(node)}
              >
                <MenuItemIcon>
                  <Trash2 size={13} />
                </MenuItemIcon>
                <span>Move to Trash</span>
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
        ) : null}
      </div>

      {isBranch ? (
        <TreeGroup {...stylex.props(styles.group)}>
          {hasChildren ? (
            node.children.map((child) => (
              <SortableTreeBranch
                key={child.id}
                node={child}
                selectedNodeId={selectedNodeId}
                readOnly={readOnly}
                expandedSet={expandedSet}
                activeDragId={activeDragId}
                overNodeId={overNodeId}
                dropIntent={dropIntent}
                invalidDropIds={invalidDropIds}
                onSelect={onSelect}
                onPrefetch={onPrefetch}
                onToggleExpand={onToggleExpand}
                onCreateChild={onCreateChild}
                onStartRename={onStartRename}
                onStartDelete={onStartDelete}
              />
            ))
          ) : (
            <div {...stylex.props(styles.emptyFolderHint)}>Empty folder</div>
          )}
        </TreeGroup>
      ) : null}
    </TreeItem>
  );
}

interface ResolvedDropTarget {
  targetId: string;
  intent: DropIntent;
}

function resolveTreeDropTarget(
  event: DragOverEvent | DragMoveEvent,
  pointer: { x: number; y: number } | null,
  nodeMap: ReadonlyMap<string, NodeTreeItemDto>,
  expandedSet: ReadonlySet<string>,
  invalidDropIds: ReadonlySet<string>,
): ResolvedDropTarget | null {
  if (!event.over) return null;
  const rawOverId = String(event.over.id);
  if (rawOverId === ROOT_DROP_ID) {
    return { targetId: ROOT_DROP_ID, intent: "after" };
  }
  if (invalidDropIds.has(rawOverId)) {
    return null;
  }

  const overNode = nodeMap.get(rawOverId);
  const overRect = event.over.rect;
  const activeRect = event.active.rect.current.translated ?? event.active.rect.current.initial;
  if (!overNode || !overRect || overRect.height <= 0) {
    return { targetId: rawOverId, intent: "inside" };
  }

  const pointerY =
    pointer?.y ?? (activeRect ? activeRect.top + activeRect.height / 2 : overRect.top + overRect.height / 2);
  const pointerX =
    pointer?.x ?? (activeRect ? activeRect.left + activeRect.width / 2 : overRect.left + overRect.width / 2);

  const relativeY = (pointerY - overRect.top) / overRect.height;
  const edgeThreshold = overNode.type === "folder" ? 0.28 : 0.32;

  if (relativeY <= edgeThreshold) {
    return { targetId: rawOverId, intent: "before" };
  }

  if (relativeY >= 1 - edgeThreshold) {
    const isExpandedWithChildren = expandedSet.has(rawOverId) && overNode.children.length > 0;
    if (isExpandedWithChildren && pointerX >= overRect.left + 12) {
      return { targetId: rawOverId, intent: "inside-first" };
    }

    // Allow outdenting by pulling pointer left when hovering the bottom of the last child in a nested group.
    if (overNode.parentId && pointerX < overRect.left - 4) {
      let stepsLeft = Math.max(1, Math.floor((overRect.left - pointerX) / OUTDENT_STEP_PX) + 1);
      let candidate = overNode;
      while (stepsLeft > 0 && candidate.parentId) {
        const parent = nodeMap.get(candidate.parentId);
        if (!parent || invalidDropIds.has(parent.id)) break;
        const siblings = parent.children;
        const isLastChild = siblings[siblings.length - 1]?.id === candidate.id;
        if (!isLastChild) break;
        candidate = parent;
        stepsLeft -= 1;
      }
      if (candidate.id !== overNode.id) {
        return { targetId: candidate.id, intent: "after" };
      }
    }

    return { targetId: rawOverId, intent: "after" };
  }

  return { targetId: rawOverId, intent: "inside" };
}

export const NodeTree = memo(function NodeTree({
  spaceId,
  nodes: providedNodes,
  selectedNodeId = null,
  readOnly = false,
  showRootCreateButton = false,
  onSelectNode,
  onNodeCreated,
  onNodeDeleted,
}: NodeTreeProps) {
  const queryClient = useQueryClient();

  const handlePrefetchNode = useCallback(
    (nodeId: string) => {
      void queryClient.prefetchQuery({
        queryKey: workspaceQueryKeys.node(nodeId),
        queryFn: () => fetchNode(nodeId),
        staleTime: 30_000,
      });
    },
    [queryClient],
  );

  const treeQuery = useQuery({
    queryKey: workspaceQueryKeys.tree(spaceId),
    queryFn: () => fetchSpaceTree(spaceId),
    enabled: providedNodes === undefined && Boolean(spaceId),
  });

  const roots = useMemo(
    () => buildNodeTree(providedNodes ?? treeQuery.data ?? []),
    [providedNodes, treeQuery.data],
  );
  const nodeMap = useMemo(() => indexTreeById(roots), [roots]);

  const [expandedIds, setExpandedIds] = useState<string[]>(() => loadExpandedIds(spaceId));
  const expandedSet = useMemo(() => new Set(expandedIds), [expandedIds]);

  useEffect(() => {
    setExpandedIds(loadExpandedIds(spaceId));
  }, [spaceId]);

  useEffect(() => {
    saveExpandedIds(spaceId, expandedIds);
  }, [expandedIds, spaceId]);

  const toggleExpand = useCallback((nodeId: string) => {
    setExpandedIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId],
    );
  }, []);

  // Automatically expand ancestors of the selected node
  useEffect(() => {
    if (!selectedNodeId) return;
    const ancestors = getAncestorIds(roots, selectedNodeId);
    if (ancestors.length === 0) return;
    setExpandedIds((prev) => {
      const merged = new Set(prev);
      let changed = false;
      for (const ancestorId of ancestors) {
        if (!merged.has(ancestorId)) {
          merged.add(ancestorId);
          changed = true;
        }
      }
      return changed ? [...merged] : prev;
    });
  }, [roots, selectedNodeId]);

  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [overNodeId, setOverNodeId] = useState<string | null>(null);
  const [dropIntent, setDropIntent] = useState<DropIntent | null>(null);
  const dropTargetRef = useRef<ResolvedDropTarget | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);

  const [renameTarget, setRenameTarget] = useState<NodeTreeItemDto | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<NodeTreeItemDto | null>(null);

  const invalidDropIds = useMemo(
    () => (activeDragId ? getDescendantIds(roots, activeDragId) : new Set<string>()),
    [activeDragId, roots],
  );

  // Track real pointer coordinates during drag for accurate edge/nest/outdent detection.
  useEffect(() => {
    if (!activeDragId) {
      pointerRef.current = null;
      return;
    }
    const handlePointerMove = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
    };
  }, [activeDragId]);

  // Auto-expand collapsed folders or parent nodes when hovering "inside" during drag.
  useEffect(() => {
    if (!activeDragId || !overNodeId || overNodeId === ROOT_DROP_ID || dropIntent !== "inside") {
      return;
    }
    if (expandedSet.has(overNodeId) || invalidDropIds.has(overNodeId)) {
      return;
    }
    const target = nodeMap.get(overNodeId);
    if (!target || (target.type !== "folder" && target.children.length === 0)) {
      return;
    }
    const timer = window.setTimeout(() => {
      setExpandedIds((prev) => (prev.includes(overNodeId) ? prev : [...prev, overNodeId]));
    }, AUTO_EXPAND_HOVER_MS);
    return () => window.clearTimeout(timer);
  }, [activeDragId, dropIntent, expandedSet, invalidDropIds, nodeMap, overNodeId]);

  const treeCollisionDetection: CollisionDetection = useCallback((args) => {
    const pointerHits = pointerWithin(args);
    if (pointerHits.length > 0) {
      return pointerHits;
    }
    return closestCenter(args);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const createMutation = useMutation({
    mutationFn: createNode,
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(spaceId) });
      setExpandedIds((prev) => {
        const next = new Set(prev);
        if (created.parentId) next.add(created.parentId);
        if (created.type === "folder") next.add(created.id);
        return next.size === prev.length ? prev : [...next];
      });
      onNodeCreated?.(created);
      onSelectNode(created.id, spaceId);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to create node");
    },
  });

  const renameMutation = useMutation({
    mutationFn: ({ nodeId, title }: { nodeId: string; title: string }) =>
      updateNode(nodeId, { title }),
    onSuccess: async (updated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(spaceId) }),
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.node(updated.id) }),
      ]);
      setRenameTarget(null);
      toast.success(`Renamed to "${updated.title}"`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to rename node");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteNode,
    onSuccess: async (_data, deletedId) => {
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(spaceId) });
      setDeleteTarget(null);
      onNodeDeleted?.(deletedId, spaceId);
      toast.success("Moved page to trash");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete node");
    },
  });

  const moveMutation = useMutation({
    mutationFn: ({
      nodeId,
      parentId,
      sortOrder,
    }: {
      nodeId: string;
      parentId: string | null;
      sortOrder: string;
    }) => moveNode(nodeId, { parentId, sortOrder }),
    onSuccess: async (_updated, variables) => {
      if (variables.parentId) {
        setExpandedIds((prev) =>
          prev.includes(variables.parentId!) ? prev : [...prev, variables.parentId!],
        );
      }
      await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.tree(spaceId) });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to move node");
    },
  });

  const handleCreateNode = (parentId: string | null, type: NodeType) => {
    createMutation.mutate({
      spaceId,
      parentId,
      type,
      title: DEFAULT_TITLES[type],
    });
  };

  const updateDropTarget = useCallback((resolved: ResolvedDropTarget | null) => {
    dropTargetRef.current = resolved;
    setOverNodeId(resolved?.targetId ?? null);
    setDropIntent(resolved?.intent ?? null);
  }, []);

  const handleDragStart = (event: DragStartEvent) => {
    const activator = event.activatorEvent;
    if (activator instanceof PointerEvent || activator instanceof MouseEvent) {
      pointerRef.current = { x: activator.clientX, y: activator.clientY };
    }
    setActiveDragId(String(event.active.id));
    updateDropTarget(null);
  };

  const handleDragOver = (event: DragOverEvent) => {
    updateDropTarget(
      resolveTreeDropTarget(event, pointerRef.current, nodeMap, expandedSet, invalidDropIds),
    );
  };

  const handleDragMove = (event: DragMoveEvent) => {
    updateDropTarget(
      resolveTreeDropTarget(event, pointerRef.current, nodeMap, expandedSet, invalidDropIds),
    );
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const draggedId = String(event.active.id);
    const resolved = dropTargetRef.current;

    setActiveDragId(null);
    updateDropTarget(null);

    if (!resolved) return;

    if (resolved.targetId === ROOT_DROP_ID) {
      const plan = computeMoveToRootEndPlan(roots, draggedId);
      if (!plan) return;
      moveMutation.mutate({
        nodeId: plan.nodeId,
        parentId: plan.parentId,
        sortOrder: plan.sortOrder,
      });
      return;
    }

    if (draggedId === resolved.targetId) return;

    if (isDescendant(roots, draggedId, resolved.targetId)) {
      toast.error("Cannot move a node into itself or one of its descendants.");
      return;
    }

    const plan = computeMovePlan(roots, draggedId, resolved.targetId, resolved.intent);
    if (!plan) return;

    moveMutation.mutate({
      nodeId: plan.nodeId,
      parentId: plan.parentId,
      sortOrder: plan.sortOrder,
    });
  };

  const handleRenameSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!renameTarget) return;
    const trimmed = renameTitle.trim();
    if (!trimmed) return;
    renameMutation.mutate({ nodeId: renameTarget.id, title: trimmed });
  };

  const activeDragNode = activeDragId ? nodeMap.get(activeDragId) ?? null : null;

  return (
    <div data-slot="merak-node-tree" {...stylex.props(styles.wrapper)}>
      {showRootCreateButton && !readOnly ? (
        <Menu>
          <MenuTrigger>
            <Plus size={13} />
            <span>New Asset</span>
          </MenuTrigger>
          <MenuContent align="start">
            <MenuGroup>
              <MenuGroupLabel>Create in Space Root</MenuGroupLabel>
              <MenuItem value="root:folder" onSelect={() => handleCreateNode(null, "folder")}>
                <MenuItemIcon>
                  <FolderPlus size={13} />
                </MenuItemIcon>
                <span>Folder</span>
              </MenuItem>
              <MenuItem value="root:doc" onSelect={() => handleCreateNode(null, "doc")}>
                <MenuItemIcon>
                  <FileText size={13} />
                </MenuItemIcon>
                <span>Markdown Page</span>
              </MenuItem>
              <MenuItem
                value="root:excalidraw"
                onSelect={() => handleCreateNode(null, "excalidraw")}
              >
                <MenuItemIcon>
                  <PenTool size={13} />
                </MenuItemIcon>
                <span>Excalidraw Whiteboard</span>
              </MenuItem>
              <MenuItem value="root:html" onSelect={() => handleCreateNode(null, "html")}>
                <MenuItemIcon>
                  <Blocks size={13} />
                </MenuItemIcon>
                <span>HTML Artifact</span>
              </MenuItem>
              <MenuItem value="root:canvas" onSelect={() => handleCreateNode(null, "canvas")}>
                <MenuItemIcon>
                  <Network size={13} />
                </MenuItemIcon>
                <span>Infinite Canvas</span>
              </MenuItem>
            </MenuGroup>
          </MenuContent>
        </Menu>
      ) : null}

      {treeQuery.isLoading && providedNodes === undefined ? (
        <div {...stylex.props(styles.emptyHint)}>Loading pages...</div>
      ) : roots.length === 0 ? (
        <div {...stylex.props(styles.emptyHint)}>No pages yet</div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={treeCollisionDetection}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onDragCancel={() => {
            setActiveDragId(null);
            updateDropTarget(null);
          }}
        >
          <Tree
            mode="single"
            aria-label="Space document tree"
            value={selectedNodeId}
            current={selectedNodeId}
            expanded={expandedIds}
            expandOnPress={false}
            onExpandedChange={(nextExpanded) => setExpandedIds(nextExpanded)}
            onValueChange={(nextValue) => {
              if (typeof nextValue === "string") {
                onSelectNode(nextValue, spaceId);
              }
            }}
            onAction={(value) => onSelectNode(value, spaceId)}
            {...stylex.props(styles.treeRoot)}
          >
            {roots.map((node) => (
              <SortableTreeBranch
                key={node.id}
                node={node}
                selectedNodeId={selectedNodeId}
                readOnly={readOnly}
                expandedSet={expandedSet}
                activeDragId={activeDragId}
                overNodeId={overNodeId}
                dropIntent={dropIntent}
                invalidDropIds={invalidDropIds}
                onSelect={(nodeId) => onSelectNode(nodeId, spaceId)}
                onPrefetch={handlePrefetchNode}
                onToggleExpand={toggleExpand}
                onCreateChild={(parentId, type) => handleCreateNode(parentId, type)}
                onStartRename={(target) => {
                  setRenameTarget(target);
                  setRenameTitle(target.title);
                }}
                onStartDelete={(target) => setDeleteTarget(target)}
              />
            ))}
          </Tree>

          {activeDragNode ? (
            <RootDropZone
              isNestedDrag={activeDragNode.parentId !== null}
              isOver={overNodeId === ROOT_DROP_ID}
            />
          ) : null}

          <DragOverlay dropAnimation={null}>
            {activeDragNode ? (
              <div {...stylex.props(styles.overlayCard)}>
                <NodeTypeIcon type={activeDragNode.type} />
                <span>{activeDragNode.title}</span>
                {overNodeId === ROOT_DROP_ID ? (
                  <span {...stylex.props(styles.overlayIntentBadge)}>
                    {activeDragNode.parentId !== null ? "Top level" : "Bottom"}
                  </span>
                ) : overNodeId && dropIntent ? (
                  <span {...stylex.props(styles.overlayIntentBadge)}>
                    {dropIntent === "inside" || dropIntent === "inside-first" ? (
                      <>
                        <CornerDownRight size={10} aria-hidden="true" />
                        <span>Child</span>
                      </>
                    ) : dropIntent === "before" ? (
                      "Sibling · Above"
                    ) : (
                      "Sibling · Below"
                    )}
                  </span>
                ) : null}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      <Dialog
        open={renameTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRenameTarget(null);
        }}
      >
        <DialogBackdrop />
        <DialogContent {...stylex.props(styles.dialogContent)}>
          <DialogTitle>Rename Page</DialogTitle>
          <DialogDescription>
            Update the title shown in the sidebar tree and search index.
          </DialogDescription>
          <form onSubmit={handleRenameSubmit} {...stylex.props(styles.form)}>
            <Stack gap="md">
              <Field name="rename-node-title">
                <FieldLabel>Title</FieldLabel>
                <Input
                  value={renameTitle}
                  onValueChange={(val) => setRenameTitle(val)}
                  autoFocus
                  required
                />
              </Field>
              <Inline justify="end" gap="sm">
                <DialogClose disabled={renameMutation.isPending}>Cancel</DialogClose>
                <Button
                  type="submit"
                  data-variant="solid"
                  disabled={renameMutation.isPending || !renameTitle.trim()}
                >
                  {renameMutation.isPending ? "Saving..." : "Save"}
                </Button>
              </Inline>
            </Stack>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>Move to Trash?</AlertDialogTitle>
          <AlertDialogDescription>
            {deleteTarget
              ? `"${deleteTarget.title}" will be soft-deleted and removed from the active tree.`
              : "This page will be soft-deleted."}
          </AlertDialogDescription>
          <Inline justify="end" gap="sm">
            <AlertDialogClose disabled={deleteMutation.isPending}>Cancel</AlertDialogClose>
            <Button
              data-variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget) {
                  deleteMutation.mutate(deleteTarget.id);
                }
              }}
            >
              {deleteMutation.isPending ? "Deleting..." : "Move to Trash"}
            </Button>
          </Inline>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});

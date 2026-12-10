import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuShortcut,
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
} from "@merak/ui";
import { colors, font, radius, shadow } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { NodeToolbar, Position } from "@xyflow/react";
import {
  BoxSelect,
  CopyPlus,
  FileText,
  Link2,
  LocateFixed,
  Trash2,
  Type,
  Ungroup,
} from "lucide-react";
import { CANVAS_NODE_COLORS } from "./canvasOps.js";

export interface CanvasNodeActionPillProps {
  isVisible: boolean;
  currentColor?: string;
  showColorPicker?: boolean;
  isGroup: boolean;
  onSelectColor?: (color?: string) => void;
  onUngroup?: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export interface CanvasMultiSelectBarProps {
  selectedCount: number;
  readOnly: boolean;
  onGroupSelected: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
}

export type CanvasContextTarget =
  | { kind: "pane"; screenX: number; screenY: number; flowX: number; flowY: number }
  | { kind: "node"; screenX: number; screenY: number; nodeId: string; isGroup: boolean };

export interface CanvasContextMenuProps {
  menu: CanvasContextTarget | null;
  selectedCount: number;
  onClose: () => void;
  onAddTextAt: (x: number, y: number) => void;
  onAddGroupAt: (x: number, y: number) => void;
  onOpenLinkDialog: () => void;
  onOpenEmbedDialog: () => void;
  onFitView: () => void;
  onDuplicateNode: (nodeId: string) => void;
  onGroupSelected: () => void;
  onUngroupNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
}

const styles = stylex.create({
  nodePill: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    height: "34px",
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: "8px",
    paddingRight: "6px",
    borderRadius: "10px",
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    boxShadow: shadow.md,
  },
  nodePillCompact: {
    paddingLeft: "6px",
  },
  colorDotBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "16px",
    width: "16px",
    height: "16px",
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    paddingRight: 0,
    borderRadius: radius.full,
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: "transparent",
    boxShadow: "none",
    cursor: "pointer",
  },
  colorDotBtnActive: {
    borderColor: colors.text,
  },
  colorDotInner: {
    width: "10px",
    height: "10px",
    borderRadius: radius.full,
  },
  pillDivider: {
    width: "1px",
    height: "16px",
    marginLeft: "3px",
    marginRight: "3px",
    backgroundColor: colors.borderSubtle,
  },
  pillIconBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "24px",
    width: "24px",
    height: "24px",
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    paddingRight: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    boxShadow: "none",
    color: {
      default: colors.textMuted,
      ":hover": colors.text,
    },
    cursor: "pointer",
  },
  pillDangerBtn: {
    color: {
      default: colors.danger,
      ":hover": colors.danger,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": "rgba(225, 98, 89, 0.14)",
    },
  },
  batchBar: {
    position: "absolute",
    top: "14px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: 46,
    display: "flex",
    alignItems: "center",
    gap: "4px",
    height: "36px",
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: "10px",
    paddingRight: "6px",
    borderRadius: "10px",
    backgroundColor: colors.bgElevated,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    boxShadow: shadow.lg,
  },
  batchCount: {
    fontSize: "12px",
    fontWeight: 600,
    color: colors.textMuted,
    paddingRight: "4px",
    userSelect: "none",
  },
  batchActionBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    height: "26px",
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: "8px",
    paddingRight: "8px",
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
    },
    boxShadow: "none",
    color: colors.text,
    fontFamily: font.sans,
    fontSize: "12px",
    fontWeight: 500,
    cursor: "pointer",
  },
  batchDangerBtn: {
    color: colors.danger,
    backgroundColor: {
      default: "transparent",
      ":hover": "rgba(225, 98, 89, 0.14)",
    },
  },
  contextMenuContent: {
    minWidth: "184px",
  },
});

export function CanvasNodeActionPill({
  isVisible,
  currentColor,
  showColorPicker = true,
  isGroup,
  onSelectColor,
  onUngroup,
  onDuplicate,
  onDelete,
}: CanvasNodeActionPillProps) {
  const normalizedCurrent = currentColor ?? "default";
  const hasColors = Boolean(showColorPicker && onSelectColor);

  const pillProps = stylex.props(styles.nodePill, !hasColors && styles.nodePillCompact);

  return (
    <NodeToolbar isVisible={isVisible} position={Position.Top} offset={10}>
      <Toolbar
        aria-label="Node actions"
        data-merak-canvas-node-toolbar="true"
        onPointerDown={(event) => event.stopPropagation()}
        {...pillProps}
        className={`nodrag nopan ${pillProps.className ?? ""}`.trim()}
      >
        {hasColors ? (
          <>
            {CANVAS_NODE_COLORS.map((color) => {
              const active = normalizedCurrent === color.id;
              return (
                <ToolbarButton
                  key={color.id}
                  type="button"
                  aria-label={`Set color ${color.label}`}
                  title={color.label}
                  onClick={() => onSelectColor?.(color.id === "default" ? undefined : color.id)}
                  {...stylex.props(styles.colorDotBtn, active && styles.colorDotBtnActive)}
                >
                  <span
                    style={{ backgroundColor: color.dot }}
                    {...stylex.props(styles.colorDotInner)}
                  />
                </ToolbarButton>
              );
            })}

            <ToolbarSeparator {...stylex.props(styles.pillDivider)} />
          </>
        ) : null}

        {isGroup && onUngroup ? (
          <ToolbarButton
            type="button"
            aria-label="Ungroup"
            title="Ungroup (⌘⇧G)"
            onClick={onUngroup}
            {...stylex.props(styles.pillIconBtn)}
          >
            <Ungroup size={14} aria-hidden="true" />
          </ToolbarButton>
        ) : null}

        <ToolbarButton
          type="button"
          aria-label="Duplicate node"
          title="Duplicate (⌘D)"
          onClick={onDuplicate}
          {...stylex.props(styles.pillIconBtn)}
        >
          <CopyPlus size={14} aria-hidden="true" />
        </ToolbarButton>

        <ToolbarButton
          type="button"
          aria-label="Delete node"
          title="Delete (Del)"
          onClick={onDelete}
          {...stylex.props(styles.pillIconBtn, styles.pillDangerBtn)}
        >
          <Trash2 size={14} aria-hidden="true" />
        </ToolbarButton>
      </Toolbar>
    </NodeToolbar>
  );
}

export function CanvasMultiSelectBar({
  selectedCount,
  readOnly,
  onGroupSelected,
  onDuplicateSelected,
  onDeleteSelected,
}: CanvasMultiSelectBarProps) {
  if (readOnly || selectedCount < 2) {
    return null;
  }

  return (
    <Toolbar
      data-merak-canvas-batch="true"
      aria-label="Multi-node actions"
      onPointerDown={(event) => event.stopPropagation()}
      {...stylex.props(styles.batchBar)}
    >
      <span {...stylex.props(styles.batchCount)}>{selectedCount} selected</span>
      <ToolbarSeparator {...stylex.props(styles.pillDivider)} />
      <ToolbarButton type="button" onClick={onGroupSelected} {...stylex.props(styles.batchActionBtn)}>
        <BoxSelect size={13} aria-hidden="true" />
        <span>Group</span>
      </ToolbarButton>
      <ToolbarButton
        type="button"
        onClick={onDuplicateSelected}
        {...stylex.props(styles.batchActionBtn)}
      >
        <CopyPlus size={13} aria-hidden="true" />
        <span>Duplicate</span>
      </ToolbarButton>
      <ToolbarButton
        type="button"
        onClick={onDeleteSelected}
        {...stylex.props(styles.batchActionBtn, styles.batchDangerBtn)}
      >
        <Trash2 size={13} aria-hidden="true" />
        <span>Delete</span>
      </ToolbarButton>
    </Toolbar>
  );
}

export function CanvasContextMenu({
  menu,
  selectedCount,
  onClose,
  onAddTextAt,
  onAddGroupAt,
  onOpenLinkDialog,
  onOpenEmbedDialog,
  onFitView,
  onDuplicateNode,
  onGroupSelected,
  onUngroupNode,
  onDeleteNode,
}: CanvasContextMenuProps) {
  if (!menu) return null;

  return (
    <Menu
      key={`${menu.kind}:${menu.screenX}:${menu.screenY}`}
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <MenuContent
        data-merak-canvas-context="true"
        anchor={{ x: menu.screenX, y: menu.screenY }}
        side="bottom"
        align="start"
        sideOffset={0}
        onPointerDown={(event) => event.stopPropagation()}
        {...stylex.props(styles.contextMenuContent)}
      >
        {menu.kind === "pane" ? (
          <>
            <MenuItem
              value="canvas:add-text"
              onSelect={() => {
                onAddTextAt(menu.flowX, menu.flowY);
                onClose();
              }}
            >
              <MenuItemIcon>
                <Type size={13} aria-hidden="true" />
              </MenuItemIcon>
              <span>Add Text Note</span>
            </MenuItem>
            <MenuItem
              value="canvas:add-group"
              onSelect={() => {
                onAddGroupAt(menu.flowX, menu.flowY);
                onClose();
              }}
            >
              <MenuItemIcon>
                <BoxSelect size={13} aria-hidden="true" />
              </MenuItemIcon>
              <span>Add Group</span>
            </MenuItem>
            <MenuItem
              value="canvas:add-link"
              onSelect={() => {
                onOpenLinkDialog();
                onClose();
              }}
            >
              <MenuItemIcon>
                <Link2 size={13} aria-hidden="true" />
              </MenuItemIcon>
              <span>Add Link Card</span>
            </MenuItem>
            <MenuItem
              value="canvas:embed-node"
              onSelect={() => {
                onOpenEmbedDialog();
                onClose();
              }}
            >
              <MenuItemIcon>
                <FileText size={13} aria-hidden="true" />
              </MenuItemIcon>
              <span>Embed Merak Node</span>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              value="canvas:fit-view"
              onSelect={() => {
                onFitView();
                onClose();
              }}
            >
              <MenuItemIcon>
                <LocateFixed size={13} aria-hidden="true" />
              </MenuItemIcon>
              <span>Fit View</span>
            </MenuItem>
          </>
        ) : (
          <>
            <MenuItem
              value="canvas:duplicate-node"
              shortcut="mod+d"
              onSelect={() => {
                onDuplicateNode(menu.nodeId);
                onClose();
              }}
            >
              <MenuItemIcon>
                <CopyPlus size={13} aria-hidden="true" />
              </MenuItemIcon>
              <span>Duplicate</span>
              <MenuShortcut />
            </MenuItem>
            {selectedCount >= 2 ? (
              <MenuItem
                value="canvas:group-selected"
                shortcut="mod+g"
                onSelect={() => {
                  onGroupSelected();
                  onClose();
                }}
              >
                <MenuItemIcon>
                  <BoxSelect size={13} aria-hidden="true" />
                </MenuItemIcon>
                <span>Group Selected</span>
                <MenuShortcut />
              </MenuItem>
            ) : null}
            {menu.isGroup ? (
              <MenuItem
                value="canvas:ungroup-node"
                shortcut="mod+shift+g"
                onSelect={() => {
                  onUngroupNode(menu.nodeId);
                  onClose();
                }}
              >
                <MenuItemIcon>
                  <Ungroup size={13} aria-hidden="true" />
                </MenuItemIcon>
                <span>Ungroup</span>
                <MenuShortcut />
              </MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem
              value="canvas:delete-node"
              destructive
              shortcut="Delete"
              onSelect={() => {
                onDeleteNode(menu.nodeId);
                onClose();
              }}
            >
              <MenuItemIcon>
                <Trash2 size={13} aria-hidden="true" />
              </MenuItemIcon>
              <span>Delete</span>
              <MenuShortcut />
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

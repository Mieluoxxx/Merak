import "@blocknote/ariakit/style.css";
import { BlockNoteView } from "@blocknote/ariakit";
import {
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  filterSuggestionItems,
  insertOrUpdateBlockForSlashMenu,
} from "@blocknote/core";
import { SyntaxHighlightingExtension } from "@blocknote/core/extensions";
import { en as blockNoteEnLocale } from "@blocknote/core/locales";
import { type CollaborationUser, withCollaboration } from "@blocknote/core/yjs";
import { ySyncPluginKey, yUndoPluginKey } from "y-prosemirror";
import {
  createReactBlockSpec,
  type DefaultReactSuggestionItem,
  FilePanelController,
  getDefaultReactSlashMenuItems,
  SideMenuController,
  SuggestionMenuController,
  useCreateBlockNote,
} from "@blocknote/react";
import {
  getMultiColumnSlashMenuItems,
  locales as multiColumnLocales,
  multiColumnDropCursor,
  withMultiColumn,
} from "@blocknote/xl-multi-column";
import {
  type AssetEditorProps,
  DEFAULT_NODE_APPEARANCE,
  extractCanvasText,
  type NodeDetailDto,
  type NodeTreeItemDto,
  type NodeType,
} from "@merak/shared";
import {
  Badge,
  Button,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  EmptyState,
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
  MenuTrigger,
  Stack,
  toast,
} from "@merak/ui";
import { colors, font, radius, shadow, space, zIndex } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import {
  Blocks,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  CopyPlus,
  ExternalLink,
  FileText,
  Folder,
  Heading1,
  Heading2,
  Heading3,
  Link2,
  List,
  ListOrdered,
  Network,
  PenTool,
  Quote,
  Radical,
  Scissors,
  Sigma,
  Trash2,
  Type,
  X,
} from "lucide-react";
import {
  createContext,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  type BlockTextLike,
  extractBlockPlainText,
} from "./blockMetrics.js";
import {
  cloneBlocksForDuplicate,
  getMerakBlockClipboard,
  setMerakBlockClipboard,
} from "./blockSelection.js";
import {
  areTocHeadingsEqual,
  extractDocumentHeadings,
  MarkdownToc,
  type TocHeading,
} from "./MarkdownToc.js";
import {
  type CommentDisplayMode,
  loadCommentDisplayMode,
  MarkdownBlockComments,
  MarkdownCommentsToolbarButton,
  saveCommentDisplayMode,
} from "./MarkdownBlockComments.js";
import { AddPropertyTrigger, NodePropertiesBar } from "./NodePropertiesBar.js";
import { createMerakCodeBlockSpec } from "./MerakCodeBlock.js";
import {
  clearImageBlockUploading,
  createMerakImageBlockSpec,
  markImageBlockUploading,
} from "./MerakImageBlock.js";
import {
  createMerakBlockEquationSpec,
  createMerakInlineEquationSpec,
  markBlockEquationAutoOpen,
  markNextInlineEquationAutoOpen,
} from "./MerakEquation.js";
import { createMerakCodeHighlighter } from "./codeHighlighter.js";
import { getCollabColorForUser, MerakYjsProvider } from "../lib/collab-provider.js";
import { useWorkspaceRealtimeContext } from "../lib/ws.js";
import {
  fetchNode,
  fetchSpaceTree,
  workspaceQueryKeys,
} from "../features/api/workspace-api.js";
import { MerakFilePanel } from "./MerakFilePanel.js";
import { MerakSideMenu } from "./MerakSideMenu.js";
import { parseCanvasContent } from "./canvasParser.js";
import "./editors.css";
import { EmbeddedExcalidrawPreview } from "./EmbeddedExcalidrawPreview.js";
import {
  HTML_ARTIFACT_SANDBOX,
  injectUiSdkIntoHtml,
  parseArtifactBridgeMessage,
} from "./htmlHelpers.js";
import {
  clampColumnWidth,
  clampEmbedHeight,
  clampImageWidth,
  DEFAULT_EMBED_HEIGHT,
  extractDocExcerpt,
  formatChildDirective,
  formatColumnsDirective,
  formatEmbedDirective,
  formatImageMarkdown,
  joinMarkdownSegments,
  normalizeImageAlignment,
  splitMarkdownWithDirectives,
} from "./markdownHelpers.js";
import {
  convertKatexHtmlToMerakEquations,
  extractInlineMathPlaceholders,
  findInlineMathMatchInText,
  formatBlockEquationMarkdown,
  hasMerakRichMarkdownSyntax,
  hydrateInlineEquationPlaceholders,
  normalizeLatexDelimitersInMarkdown,
  replaceInlineEquationsWithPlaceholders,
  restoreInlineMathInMarkdown,
} from "./mathHelpers.js";
import { formatMediaUrl, isNodeType, NODE_TYPE_META, useGlobalSaveShortcut } from "./shared.js";
import { useBlockMarqueeSelection } from "./useBlockMarqueeSelection.js";

interface MarkdownBlockContextValue {
  spaceId: string;
  theme: "light" | "dark";
  onOpenNode: (nodeId: string) => void;
  resolveNode?: (nodeId: string) => Promise<NodeDetailDto | null>;
}

const MarkdownBlockContext = createContext<MarkdownBlockContextValue>({
  spaceId: "",
  theme: "light",
  onOpenNode: () => {},
});

const MOBILE_EDITOR_MEDIA = "@media (max-width: 639px)" as const;

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: {
      default: "440px",
      [MOBILE_EDITOR_MEDIA]: "0px",
    },
    backgroundColor: "transparent",
    color: colors.text,
    fontFamily: font.sans,
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: 0,
    overflow: "hidden",
  },
  hintText: {
    fontSize: font.sizeXs,
    color: colors.textSubtle,
  },
  editorStage: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  editorScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    backgroundColor: "transparent",
  },
  childCardButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.bgSubtle,
    color: colors.text,
    cursor: "pointer",
    textAlign: "left",
    marginBlock: space.xs,
    transition: "background-color 120ms ease, border-color 120ms ease",
  },
  childCardTitle: {
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
  },
  embedShell: {
    width: "100%",
    marginBlock: space.sm,
    borderRadius: radius.lg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.bgElevated,
    boxShadow: shadow.sm,
    overflow: "hidden",
  },
  embedHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    paddingBlock: space.xs,
    paddingInline: space.md,
    backgroundColor: colors.bgSubtle,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.borderSubtle,
  },
  embedTitle: {
    fontSize: font.sizeSm,
    fontWeight: 600,
    color: colors.text,
  },
  embedBody: {
    padding: space.md,
    fontSize: font.sizeSm,
    lineHeight: 1.55,
    color: colors.textMuted,
  },
  embedIframeWrap: {
    width: "100%",
    backgroundColor: colors.bg,
  },
  embedIframe: {
    display: "block",
    width: "100%",
    height: "100%",
    borderWidth: 0,
    borderStyle: "none",
  },
  excerptText: {
    margin: 0,
    whiteSpace: "pre-wrap",
    color: colors.textMuted,
    fontSize: font.sizeSm,
    lineHeight: 1.6,
  },
  dialogBackdrop: {
    position: "fixed",
    inset: 0,
    backgroundColor: "rgba(0, 0, 0, 0.45)",
    zIndex: 300,
  },
  dialogContent: {
    position: "fixed",
    top: "50%",
    left: "50%",
    transform: "translate(-50%, -50%)",
    width: "min(440px, calc(100dvw - 32px))",
    backgroundColor: colors.bgElevated,
    color: colors.text,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    boxShadow: shadow.lg,
    padding: space.xl,
    zIndex: 310,
  },
  dialogTitle: {
    margin: 0,
    fontSize: font.sizeLg,
    fontWeight: 600,
  },
  dialogDesc: {
    margin: 0,
    fontSize: font.sizeSm,
    color: colors.textMuted,
  },
  dialogFooter: {
    display: "flex",
    justifyContent: "flex-end",
    gap: "10px",
    marginTop: "4px",
    paddingTop: "14px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: colors.borderSubtle,
  },
  marqueeBox: {
    position: "fixed",
    backgroundColor: "rgba(35, 131, 226, 0.14)",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "rgba(35, 131, 226, 0.38)",
    borderRadius: "2px",
    pointerEvents: "none",
    zIndex: zIndex.dropdown,
  },
  batchBar: {
    position: "fixed",
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    height: "36px",
    paddingBlock: 0,
    paddingInline: "6px",
    borderRadius: radius.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.bgElevated,
    boxShadow: shadow.md,
    zIndex: zIndex.popover,
    color: colors.text,
  },
  batchCount: {
    paddingInline: "8px",
    fontSize: font.sizeXs,
    fontWeight: 500,
    color: colors.textMuted,
    whiteSpace: "nowrap",
  },
  batchDivider: {
    width: "1px",
    height: "16px",
    backgroundColor: colors.borderSubtle,
    marginInline: "2px",
    flexShrink: 0,
  },
  batchActionButton: {
    height: "26px",
    paddingInline: "8px",
    fontSize: font.sizeXs,
    borderRadius: "6px",
  },
  batchDeleteButton: {
    height: "26px",
    paddingInline: "8px",
    fontSize: font.sizeXs,
    borderRadius: "6px",
    color: colors.danger,
  },
  batchCloseButton: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "24px",
    height: "24px",
    padding: 0,
    borderRadius: "6px",
  },
  batchMenuContent: {
    minWidth: "200px",
  },
});

const NON_CONVERTIBLE_BLOCK_TYPES = new Set([
  "merakChild",
  "merakEmbed",
  "columnList",
  "column",
  "image",
  "file",
  "video",
  "audio",
  "table",
  "divider",
]);

function NodeTypeIcon({ type, size = 15 }: { type: NodeType; size?: number }) {
  switch (type) {
    case "folder":
      return <Folder size={size} />;
    case "doc":
      return <FileText size={size} />;
    case "excalidraw":
      return <PenTool size={size} />;
    case "html":
      return <Blocks size={size} />;
    case "canvas":
      return <Network size={size} />;
  }
}

function findNodeMetaInTree(
  items: readonly NodeTreeItemDto[] | undefined,
  targetId: string,
): { title: string; type: NodeType } | null {
  if (!items || !targetId) return null;
  for (const item of items) {
    if (item.id === targetId) {
      return { title: item.title, type: item.type };
    }
    if (item.children && item.children.length > 0) {
      const found = findNodeMetaInTree(item.children, targetId);
      if (found) return found;
    }
  }
  return null;
}

function ChildNodeCardView({
  nodeId,
  nodeType,
  title,
}: {
  nodeId: string;
  nodeType: NodeType;
  title: string;
}) {
  const { spaceId, onOpenNode } = useContext(MarkdownBlockContext);

  const selectTreeMeta = useCallback(
    (items: NodeTreeItemDto[]) => findNodeMetaInTree(items, nodeId),
    [nodeId],
  );

  const treeNodeQuery = useQuery({
    queryKey: workspaceQueryKeys.tree(spaceId),
    queryFn: () => fetchSpaceTree(spaceId),
    enabled: Boolean(spaceId && nodeId),
    select: selectTreeMeta,
  });

  const liveFromTree = treeNodeQuery.data ?? null;

  const selectNodeMeta = useCallback(
    (detail: NodeDetailDto) => ({ title: detail.title, type: detail.type }),
    [],
  );

  const fallbackNodeQuery = useQuery({
    queryKey: workspaceQueryKeys.node(nodeId),
    queryFn: () => fetchNode(nodeId),
    enabled: Boolean(nodeId && (!spaceId || (treeNodeQuery.isFetched && !liveFromTree))),
    staleTime: 30_000,
    retry: false,
    select: selectNodeMeta,
  });

  const resolvedType: NodeType = liveFromTree?.type ?? fallbackNodeQuery.data?.type ?? nodeType;
  const resolvedTitle = liveFromTree?.title ?? fallbackNodeQuery.data?.title ?? title;
  const meta = NODE_TYPE_META[resolvedType];

  return (
    <button
      type="button"
      contentEditable={false}
      onClick={() => {
        if (nodeId) onOpenNode(nodeId);
      }}
      {...stylex.props(styles.childCardButton)}
    >
      <Inline gap="sm">
        <NodeTypeIcon type={resolvedType} size={16} />
        <span {...stylex.props(styles.childCardTitle)}>
          {resolvedTitle || meta.defaultChildTitle}
        </span>
        <Badge tone="accent">{meta.shortLabel}</Badge>
      </Inline>
      <Inline gap="xs">
        <span {...stylex.props(styles.hintText)}>Open</span>
        <ChevronRight size={15} />
      </Inline>
    </button>
  );
}

function EmbeddedHtmlPreview({
  node,
  height,
  theme,
}: {
  node: NodeDetailDto;
  height: number;
  theme: "light" | "dark";
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const srcDoc = useMemo(() => injectUiSdkIntoHtml(node.content), [node.content]);

  const sendTheme = useCallback(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage({ type: "merak:theme", theme }, "*");
    } catch {
      // Ignore detached iframe postMessage failures.
    }
  }, [theme]);

  useEffect(() => {
    sendTheme();
  }, [sendTheme]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const parsed = parseArtifactBridgeMessage(event.data);
      if (parsed?.type === "merak:ready") {
        sendTheme();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [sendTheme]);

  return (
    <div style={{ height: `${height}px` }} {...stylex.props(styles.embedIframeWrap)}>
      <iframe
        ref={iframeRef}
        title={`Embedded HTML Artifact: ${node.title}`}
        sandbox={HTML_ARTIFACT_SANDBOX}
        srcDoc={srcDoc}
        onLoad={sendTheme}
        {...stylex.props(styles.embedIframe)}
      />
    </div>
  );
}

function EmbeddedNodeView({ nodeId, height }: { nodeId: string; height: number }) {
  const { onOpenNode, resolveNode, theme } = useContext(MarkdownBlockContext);
  const [resolved, setResolved] = useState<NodeDetailDto | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "loaded" | "error">("idle");

  useEffect(() => {
    if (!nodeId || !resolveNode) {
      setResolved(null);
      setStatus("idle");
      return;
    }

    let cancelled = false;
    setStatus("loading");
    resolveNode(nodeId)
      .then((detail) => {
        if (cancelled) return;
        setResolved(detail);
        setStatus("loaded");
      })
      .catch(() => {
        if (cancelled) return;
        setResolved(null);
        setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [nodeId, resolveNode]);

  const renderPreviewBody = () => {
    if (!nodeId) {
      return (
        <EmptyState
          title="Missing embedded node ID"
          description="Specify a valid node ID in ::embed{node=...}."
        />
      );
    }
    if (!resolveNode) {
      return (
        <div {...stylex.props(styles.embedBody)}>
          <Inline justify="between">
            <span>Embedded node `{nodeId}` (preview resolver unavailable)</span>
            <Button onClick={() => onOpenNode(nodeId)}>
              <ExternalLink size={13} />
              Open
            </Button>
          </Inline>
        </div>
      );
    }
    if (status === "loading") {
      return <div {...stylex.props(styles.embedBody)}>Loading embedded node preview…</div>;
    }
    if (status === "error" || !resolved) {
      return (
        <EmptyState
          title="Embedded node not found"
          description={`Could not resolve node "${nodeId}".`}
          action={
            <Button onClick={() => onOpenNode(nodeId)}>
              <ExternalLink size={13} />
              Open Node
            </Button>
          }
        />
      );
    }

    switch (resolved.type) {
      case "folder":
        return (
          <div {...stylex.props(styles.embedBody)}>
            <p {...stylex.props(styles.excerptText)}>
              Workspace folder — click Open to browse nested pages and subfolders.
            </p>
          </div>
        );
      case "doc":
        return (
          <div {...stylex.props(styles.embedBody)}>
            <p {...stylex.props(styles.excerptText)}>{extractDocExcerpt(resolved.content, 360)}</p>
          </div>
        );
      case "excalidraw":
        return <EmbeddedExcalidrawPreview node={resolved} height={height} theme={theme} />;
      case "html":
        return <EmbeddedHtmlPreview node={resolved} height={height} theme={theme} />;
      case "canvas": {
        const canvasDoc = parseCanvasContent(resolved.content);
        const textSummary = extractCanvasText(resolved.content);
        return (
          <div {...stylex.props(styles.embedBody)}>
            <Stack gap="sm">
              <Inline gap="sm">
                <Badge tone="accent">JSON Canvas 1.0</Badge>
                <Badge tone="neutral">{canvasDoc.nodes.length} nodes</Badge>
                <Badge tone="neutral">{canvasDoc.edges.length} edges</Badge>
              </Inline>
              {textSummary ? (
                <p {...stylex.props(styles.excerptText)}>{textSummary.slice(0, 240)}</p>
              ) : (
                <p {...stylex.props(styles.excerptText)}>
                  Infinite canvas board — click Open to explore spatial nodes and connections.
                </p>
              )}
            </Stack>
          </div>
        );
      }
    }
  };

  const resolvedType: NodeType = resolved?.type ?? "doc";

  return (
    <div contentEditable={false} {...stylex.props(styles.embedShell)}>
      <div {...stylex.props(styles.embedHeader)}>
        <Inline gap="sm">
          <NodeTypeIcon type={resolvedType} size={15} />
          <span {...stylex.props(styles.embedTitle)}>
            {resolved?.title ?? `Node ${nodeId}`}
          </span>
          <Badge tone="neutral">
            {resolved ? NODE_TYPE_META[resolved.type].shortLabel : "Embed"}
          </Badge>
        </Inline>
        <Button onClick={() => onOpenNode(nodeId)}>
          <ExternalLink size={13} />
          Open
        </Button>
      </div>
      {renderPreviewBody()}
    </div>
  );
}

const createMerakChildBlock = createReactBlockSpec(
  {
    type: "merakChild",
    propSchema: {
      nodeId: { default: "" },
      nodeType: {
        default: "doc" as const,
        values: ["doc", "excalidraw", "html", "canvas", "folder"] as const,
      },
      title: { default: "Untitled Page" },
    },
    content: "none",
  },
  {
    render: (props) => {
      const nodeType = isNodeType(props.block.props.nodeType)
        ? props.block.props.nodeType
        : "doc";
      return (
        <ChildNodeCardView
          nodeId={props.block.props.nodeId}
          nodeType={nodeType}
          title={props.block.props.title}
        />
      );
    },
    toExternalHTML: (props) => {
      const nodeType = isNodeType(props.block.props.nodeType)
        ? props.block.props.nodeType
        : "doc";
      return (
        <p data-merak-child={props.block.props.nodeId}>
          {formatChildDirective({
            nodeId: props.block.props.nodeId,
            nodeType,
            title: props.block.props.title,
          })}
        </p>
      );
    },
  },
);

const createMerakEmbedBlock = createReactBlockSpec(
  {
    type: "merakEmbed",
    propSchema: {
      nodeId: { default: "" },
      height: { default: String(DEFAULT_EMBED_HEIGHT) },
    },
    content: "none",
  },
  {
    render: (props) => (
      <EmbeddedNodeView
        nodeId={props.block.props.nodeId}
        height={clampEmbedHeight(props.block.props.height)}
      />
    ),
    toExternalHTML: (props) => (
      <p data-merak-embed={props.block.props.nodeId}>
        {formatEmbedDirective({
          nodeId: props.block.props.nodeId,
          height: clampEmbedHeight(props.block.props.height),
        })}
      </p>
    ),
  },
);

const DIRECT_IMAGE_URL_REGEX =
  /^https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?(?:#\S*)?$/i;

function extractImageFilesFromDataTransfer(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return [];

  if (dataTransfer.files && dataTransfer.files.length > 0) {
    return Array.from(dataTransfer.files).filter((file) => file.type.startsWith("image/"));
  }

  if (dataTransfer.items) {
    const files: File[] = [];
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    return files;
  }

  return [];
}

const merakMarkdownSchema = withMultiColumn(
  BlockNoteSchema.create({
    blockSpecs: {
      ...defaultBlockSpecs,
      codeBlock: createMerakCodeBlockSpec(),
      image: createMerakImageBlockSpec(),
      merakBlockEquation: createMerakBlockEquationSpec(),
      merakChild: createMerakChildBlock(),
      merakEmbed: createMerakEmbedBlock(),
    },
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      merakEquation: createMerakInlineEquationSpec(),
    },
  }),
);

type MerakMarkdownEditorInstance = typeof merakMarkdownSchema.BlockNoteEditor;
type MerakPartialBlock = typeof merakMarkdownSchema.PartialBlock;

function serializeEditorToMerakMarkdown(
  editor: MerakMarkdownEditorInstance,
  blocks: readonly Record<string, unknown>[] = editor.document as unknown as readonly Record<string, unknown>[],
): string {
  const parts: string[] = [];
  let standardGroup: Record<string, unknown>[] = [];

  const flushStandardGroup = () => {
    if (standardGroup.length === 0) return;
    const { blocks: prepared, equations } = replaceInlineEquationsWithPlaceholders(standardGroup);
    const md = restoreInlineMathInMarkdown(
      editor.blocksToMarkdownLossy(prepared as unknown as typeof editor.document),
      equations,
    );
    if (md.trim().length > 0) {
      parts.push(md.trim());
    }
    standardGroup = [];
  };

  for (const rawBlock of blocks) {
    const blockType = rawBlock.type;
    const props = (rawBlock.props ?? {}) as Record<string, unknown>;
    const children = Array.isArray(rawBlock.children)
      ? (rawBlock.children as readonly Record<string, unknown>[])
      : [];

    if (blockType === "merakChild") {
      flushStandardGroup();
      const nodeId = typeof props.nodeId === "string" ? props.nodeId : "";
      if (nodeId) {
        const nodeType = typeof props.nodeType === "string" ? props.nodeType : "doc";
        const title = typeof props.title === "string" ? props.title : "Untitled";
        parts.push(
          formatChildDirective({
            nodeId,
            nodeType: isNodeType(nodeType) ? nodeType : "doc",
            title,
          }),
        );
      }
    } else if (blockType === "merakEmbed") {
      flushStandardGroup();
      const nodeId = typeof props.nodeId === "string" ? props.nodeId : "";
      if (nodeId) {
        parts.push(
          formatEmbedDirective({
            nodeId,
            height: clampEmbedHeight(props.height),
          }),
        );
      }
    } else if (blockType === "merakBlockEquation") {
      flushStandardGroup();
      const latex = typeof props.latex === "string" ? props.latex : "";
      const formatted = formatBlockEquationMarkdown(latex);
      if (formatted) {
        parts.push(formatted);
      }
    } else if (blockType === "image") {
      flushStandardGroup();
      const url = typeof props.url === "string" ? props.url : "";
      if (url) {
        parts.push(
          formatImageMarkdown({
            url,
            caption: typeof props.caption === "string" ? props.caption : "",
            previewWidth: clampImageWidth(props.previewWidth),
            textAlignment: normalizeImageAlignment(props.textAlignment),
          }),
        );
      }
    } else if (blockType === "columnList") {
      flushStandardGroup();
      const cols = children
        .filter((child) => child.type === "column")
        .map((col) => {
          const colProps = (col.props ?? {}) as Record<string, unknown>;
          const colChildren = Array.isArray(col.children)
            ? (col.children as readonly Record<string, unknown>[])
            : [];
          return {
            width: clampColumnWidth(colProps.width),
            markdown: serializeEditorToMerakMarkdown(editor, colChildren),
          };
        });
      if (cols.length > 0) {
        parts.push(formatColumnsDirective(cols));
      }
    } else {
      standardGroup.push(rawBlock);
    }
  }

  flushStandardGroup();
  return joinMarkdownSegments(parts);
}

function parseMerakMarkdownToBlocks(
  editor: MerakMarkdownEditorInstance,
  markdown: string,
): MerakPartialBlock[] {
  const segments = splitMarkdownWithDirectives(markdown);
  if (segments.length === 0) {
    return [{ type: "paragraph" }];
  }

  const blocks: MerakPartialBlock[] = [];
  for (const segment of segments) {
    if (segment.kind === "child") {
      blocks.push({
        type: "merakChild",
        props: {
          nodeId: segment.nodeId,
          nodeType: segment.nodeType,
          title: segment.title,
        },
      });
    } else if (segment.kind === "embed") {
      blocks.push({
        type: "merakEmbed",
        props: {
          nodeId: segment.nodeId,
          height: String(segment.height),
        },
      });
    } else if (segment.kind === "equation") {
      blocks.push({
        type: "merakBlockEquation",
        props: {
          latex: segment.latex,
        },
      });
    } else if (segment.kind === "image") {
      blocks.push({
        type: "image",
        props: {
          url: segment.url,
          caption: segment.caption,
          ...(segment.previewWidth !== undefined ? { previewWidth: segment.previewWidth } : {}),
          ...(segment.textAlignment !== undefined ? { textAlignment: segment.textAlignment } : {}),
        },
      });
    } else if (segment.kind === "columns") {
      if (segment.columns.length >= 2) {
        blocks.push({
          type: "columnList",
          children: segment.columns.map((col) => {
            const colBlocks = parseMerakMarkdownToBlocks(editor, col.markdown);
            const normalizedChildren =
              colBlocks.length > 0 ? colBlocks : ([{ type: "paragraph" }] as MerakPartialBlock[]);
            return {
              type: "column",
              props: { width: clampColumnWidth(col.width) },
              children: normalizedChildren as unknown as never[],
            };
          }),
        } as unknown as MerakPartialBlock);
      } else if (segment.columns[0]) {
        blocks.push(...parseMerakMarkdownToBlocks(editor, segment.columns[0].markdown));
      }
    } else {
      const { markdown: extracted, equations } = extractInlineMathPlaceholders(segment.markdown);
      const parsed = editor.tryParseMarkdownToBlocks(extracted);
      blocks.push(...(hydrateInlineEquationPlaceholders(parsed, equations) as MerakPartialBlock[]));
    }
  }

  return blocks.length > 0 ? blocks : [{ type: "paragraph" }];
}

function renderMerakCollabCursor(user: CollaborationUser): HTMLElement {
  const base = document.createElement("span");
  base.classList.add("bn-collaboration-cursor__base");
  base.setAttribute("data-active", "true");
  if (typeof user.id === "string" && user.id) {
    base.setAttribute("data-collab-user-id", user.id);
  }

  const caret = document.createElement("span");
  caret.setAttribute("contenteditable", "false");
  caret.classList.add("bn-collaboration-cursor__caret");
  caret.style.backgroundColor = user.color;

  const label = document.createElement("span");
  label.classList.add("bn-collaboration-cursor__label");
  label.style.backgroundColor = user.color;
  label.textContent = user.name || "Collaborator";

  caret.appendChild(label);
  base.appendChild(document.createTextNode("\u2060"));
  base.appendChild(caret);
  base.appendChild(document.createTextNode("\u2060"));
  return base;
}

interface MarkdownEditorInnerProps extends AssetEditorProps {
  collabProvider: MerakYjsProvider | null;
  collabUser: { id: string; name: string; color: string } | null;
}

export function MarkdownEditor(props: AssetEditorProps) {
  const { wsClient, currentUser, requestNodeResync } = useWorkspaceRealtimeContext();
  const [sessionNonce, setSessionNonce] = useState(0);
  const [collabFallback, setCollabFallback] = useState(false);
  const [collabSession, setCollabSession] = useState<{
    key: string;
    provider: MerakYjsProvider;
    user: { id: string; name: string; color: string };
  } | null>(null);

  const readOnlyRef = useRef(Boolean(props.readOnly));
  readOnlyRef.current = Boolean(props.readOnly);

  const requestNodeResyncRef = useRef(requestNodeResync);
  requestNodeResyncRef.current = requestNodeResync;

  const currentUserId = currentUser?.id ?? null;
  const currentUserName = currentUser?.name ?? null;
  const collabUser = useMemo(() => {
    if (!currentUserId || !currentUserName) return null;
    return {
      id: currentUserId,
      name: currentUserName,
      color: getCollabColorForUser(currentUserId),
    };
  }, [currentUserId, currentUserName]);

  const collabEnabled = Boolean(wsClient && collabUser && !collabFallback);
  const expectedKey = `${props.node.id}:${sessionNonce}`;

  useEffect(() => {
    setCollabFallback(false);
  }, [props.node.id]);

  useEffect(() => {
    if (!wsClient || !collabUser || collabFallback) {
      setCollabSession(null);
      return;
    }

    const provider = new MerakYjsProvider({
      wsClient,
      nodeId: props.node.id,
      user: collabUser,
      readOnly: readOnlyRef.current,
      onSeedConflict: () => {
        setSessionNonce((n) => n + 1);
      },
      onGenerationReset: () => {
        requestNodeResyncRef.current(props.node.id);
      },
      onCollabFallback: () => {
        setCollabFallback(true);
      },
      onCollabError: (code, message) => {
        if (code === "READ_ONLY" || code === "NODE_LOCKED" || code === "FORBIDDEN") {
          toast.error(message);
        }
      },
    });

    setCollabSession({
      key: `${props.node.id}:${sessionNonce}`,
      provider,
      user: collabUser,
    });

    return () => {
      provider.destroy();
      setCollabSession((prev) => (prev?.provider === provider ? null : prev));
    };
  }, [wsClient, props.node.id, collabUser, sessionNonce, collabFallback]);

  useEffect(() => {
    collabSession?.provider.setReadOnly(Boolean(props.readOnly));
  }, [collabSession, props.readOnly]);

  if (!collabEnabled) {
    return (
      <MarkdownEditorInner
        key={props.node.id}
        {...props}
        collabProvider={null}
        collabUser={null}
      />
    );
  }

  if (!collabSession || collabSession.key !== expectedKey) {
    const docAppearance = props.node.appearance ?? DEFAULT_NODE_APPEARANCE;
    return (
      <section
        aria-label={`Markdown Editor: ${props.node.title}`}
        {...stylex.props(styles.root)}
      >
        <div {...stylex.props(styles.editorStage)}>
          <div
            data-merak-editor="markdown"
            data-merak-theme={props.theme}
            data-merak-doc-font={docAppearance.fontStyle}
            data-merak-doc-small={docAppearance.smallText ? "true" : undefined}
            data-merak-doc-full={docAppearance.fullWidth ? "true" : undefined}
            {...stylex.props(styles.editorScroll)}
          >
            <div className="merak-editor-canvas">
              <div className="merak-page-title-wrap">
                <textarea
                  rows={1}
                  aria-label="Page title"
                  placeholder="New page"
                  readOnly
                  value={props.node.title}
                  className="merak-page-title-input"
                />
                <NodePropertiesBar properties={props.node.properties} readOnly />
              </div>
              <div
                data-slot="merak-collab-skeleton"
                className="merak-doc-skeleton"
                role="status"
                aria-live="polite"
                aria-busy="true"
                aria-label="Syncing document"
              >
                <div className="merak-doc-skeleton-line" style={{ width: "86%" }} />
                <div className="merak-doc-skeleton-line" style={{ width: "94%" }} />
                <div className="merak-doc-skeleton-line" style={{ width: "68%" }} />
                <div className="merak-doc-skeleton-gap" />
                <div className="merak-doc-skeleton-line" style={{ width: "91%" }} />
                <div className="merak-doc-skeleton-line" style={{ width: "78%" }} />
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <MarkdownEditorInner
      key={collabSession.key}
      {...props}
      collabProvider={collabSession.provider}
      collabUser={collabSession.user}
    />
  );
}

function MarkdownEditorInner({
  node,
  readOnly = false,
  theme,
  onChange,
  onSave,
  onCollabProject,
  onEditActivity,
  onTitleChange,
  onTitleCommit,
  onUpdateMeta,
  headerActionsContainer,
  onUploadMedia,
  onCreateChild,
  onOpenNode,
  resolveNode,
  collabProvider,
  collabUser,
}: MarkdownEditorInnerProps) {
  const docAppearance = node.appearance ?? DEFAULT_NODE_APPEARANCE;
  const [activeHandleBlockId, setActiveHandleBlockId] = useState<string | null>(null);
  const [embedDialogOpen, setEmbedDialogOpen] = useState(false);
  const [embedNodeId, setEmbedNodeId] = useState("");
  const [embedHeight, setEmbedHeight] = useState(String(DEFAULT_EMBED_HEIGHT));

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const onCollabProjectRef = useRef(onCollabProject);
  onCollabProjectRef.current = onCollabProject;

  const onEditActivityRef = useRef(onEditActivity);
  onEditActivityRef.current = onEditActivity;

  const nodeContentRef = useRef(node.content);
  nodeContentRef.current = node.content;

  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const [isCollabSynced, setIsCollabSynced] = useState(
    !collabProvider || Boolean(collabProvider.warmFromCache),
  );
  const [isCollabReady, setIsCollabReady] = useState(!collabProvider);
  const isCollabReadyRef = useRef(!collabProvider);
  isCollabReadyRef.current = isCollabReady;
  const pendingLocalProjectionRef = useRef(false);
  const lastCommittedSeqRef = useRef<{ collabGeneration: number; seq: number } | null>(null);
  const projectionDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const projectionMaxWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tocSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const effectiveReadOnly = readOnly || (Boolean(collabProvider) && !isCollabReady);

  const onUploadMediaRef = useRef(onUploadMedia);
  onUploadMediaRef.current = onUploadMedia;

  const onCreateChildRef = useRef(onCreateChild);
  onCreateChildRef.current = onCreateChild;

  const [tocHeadings, setTocHeadings] = useState<TocHeading[]>([]);
  const [docRevision, setDocRevision] = useState(0);
  const [isImageDragOver, setIsImageDragOver] = useState(false);
  const [commentDisplayMode, setCommentDisplayMode] = useState<CommentDisplayMode>(() =>
    loadCommentDisplayMode(),
  );
  const [commentRailActive, setCommentRailActive] = useState(false);
  const [activeCommentThreadId, setActiveCommentThreadId] = useState<string | null>(null);
  const [commentRequest, setCommentRequest] = useState<{ blockId: string; seq: number } | null>(
    null,
  );

  const handleRequestCommentBlock = useCallback(
    (blockId: string) => {
      if (readOnly) return;
      setCommentRequest((prev) => ({ blockId, seq: (prev?.seq ?? 0) + 1 }));
    },
    [readOnly],
  );

  const handleCommentDisplayModeChange = useCallback((mode: CommentDisplayMode) => {
    setCommentDisplayMode(mode);
    saveCommentDisplayMode(mode);
  }, []);
  const isHydratingRef = useRef(false);
  const isAutoConvertingMathRef = useRef(false);
  const suppressMathAutoConvertRef = useRef(false);
  const undoCaptureStartAtRef = useRef(0);
  const lastEditKindRef = useRef<"insert" | "delete" | "other" | null>(null);
  const userHasEditedRef = useRef(false);
  const hydratedNodeIdRef = useRef<string | null>(null);
  const lastEmittedMarkdownRef = useRef<string>(node.content);
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const selectionControlRef = useRef<{
    selectedIds: string[];
    setSelectedIds: (ids: string[]) => void;
    clearSelection: () => void;
  }>({
    selectedIds: [],
    setSelectedIds: () => {},
    clearSelection: () => {},
  });

  const syntaxHighlighting = useMemo(
    () =>
      SyntaxHighlightingExtension({
        createHighlighter: createMerakCodeHighlighter,
      }),
    [],
  );

  const editor = useCreateBlockNote(
    (() => {
      const baseOptions = {
        schema: merakMarkdownSchema,
        dropCursor: multiColumnDropCursor,
        dictionary: {
          ...blockNoteEnLocale,
          multi_column: multiColumnLocales.en,
        },
        extensions: [syntaxHighlighting],
        uploadFile: async (file: File) => {
          const media = await onUploadMediaRef.current(file);
          return formatMediaUrl(media);
        },
      };

      if (!collabProvider || !collabUser) {
        return baseOptions;
      }

      return withCollaboration({
        ...baseOptions,
        collaboration: {
          fragment: collabProvider.doc.getXmlFragment("document-store"),
          provider: { awareness: collabProvider.awareness },
          user: collabUser,
          showCursorLabels: "always",
          renderCursor: renderMerakCollabCursor,
        },
      });
    })(),
    [collabProvider, collabUser],
  );

  const stopUndoCapturing = useCallback(() => {
    undoCaptureStartAtRef.current = 0;
    lastEditKindRef.current = null;
    if (collabProvider) {
      yUndoPluginKey.getState(editor.prosemirrorState)?.undoManager?.stopCapturing();
    }
  }, [collabProvider, editor]);

  const replaceBlocksWithoutHistory = useCallback(
    (nextBlocks: MerakPartialBlock[]) => {
      const existingBlocks = editor.document;
      editor.transact((tr) => {
        tr.setMeta("addToHistory", false);
        editor.replaceBlocks(existingBlocks, nextBlocks);
      });
      if (collabProvider) {
        yUndoPluginKey.getState(editor.prosemirrorState)?.undoManager?.clear();
      }
      undoCaptureStartAtRef.current = 0;
      lastEditKindRef.current = null;
    },
    [collabProvider, editor],
  );

  const runEditorUndoRedo = useCallback(
    (direction: "undo" | "redo") => {
      if (effectiveReadOnly) return;

      // Flush pending DOM mutations (e.g. rapid typing or just-finished IME composition)
      // into ProseMirror/Yjs before executing undo/redo.
      const pmView = editor.prosemirrorView as unknown as {
        domObserver?: { flush?: () => void };
      };
      pmView.domObserver?.flush?.();

      stopUndoCapturing();
      suppressMathAutoConvertRef.current = true;

      // Work around y-prosemirror + yjs timing bug where `stack-item-popped` fires AFTER
      // `binding._typeChanged`, causing cursor restoration to lag by one undo/redo step.
      const ySyncState = collabProvider
        ? (ySyncPluginKey.getState(editor.prosemirrorState) as
            | { binding?: { beforeTransactionSelection: unknown } }
            | undefined)
        : undefined;
      const yUndoState = collabProvider
        ? yUndoPluginKey.getState(editor.prosemirrorState)
        : undefined;
      const um = yUndoState?.undoManager;
      const binding = ySyncState?.binding;

      if (um && binding) {
        const stack = direction === "undo" ? um.undoStack : um.redoStack;
        const nextItem = stack.length > 0 ? stack[stack.length - 1] : null;
        binding.beforeTransactionSelection = nextItem?.meta.get(binding) ?? null;
      }

      try {
        if (direction === "undo") {
          editor.undo();
        } else {
          editor.redo();
        }
      } finally {
        if (binding) {
          binding.beforeTransactionSelection = null;
        }
        if (!editor.isFocused()) {
          editor.focus();
        }
        queueMicrotask(() => {
          suppressMathAutoConvertRef.current = false;
        });
      }
    },
    [collabProvider, editor, effectiveReadOnly, stopUndoCapturing],
  );

  const syncTocHeadingsImmediate = useCallback(() => {
    setDocRevision((rev) => rev + 1);
    const next = extractDocumentHeadings(editor.document as readonly BlockTextLike[]);
    setTocHeadings((prev) => (areTocHeadingsEqual(prev, next) ? prev : next));
  }, [editor]);

  // Debounce TOC extraction & comment revision notifications so rapid typing does 0 React state updates per keystroke.
  const syncTocHeadings = useCallback(() => {
    if (tocSyncTimerRef.current !== null) {
      clearTimeout(tocSyncTimerRef.current);
    }
    tocSyncTimerRef.current = setTimeout(() => {
      tocSyncTimerRef.current = null;
      syncTocHeadingsImmediate();
    }, 250);
  }, [syncTocHeadingsImmediate]);

  useEffect(() => {
    return () => {
      if (tocSyncTimerRef.current !== null) {
        clearTimeout(tocSyncTimerRef.current);
        tocSyncTimerRef.current = null;
      }
      if (projectionDebounceTimerRef.current !== null) {
        clearTimeout(projectionDebounceTimerRef.current);
        projectionDebounceTimerRef.current = null;
      }
      if (projectionMaxWaitTimerRef.current !== null) {
        clearTimeout(projectionMaxWaitTimerRef.current);
        projectionMaxWaitTimerRef.current = null;
      }
    };
  }, []);

  const getCommentDocumentBlocks = useCallback(
    () =>
      editor.document as unknown as readonly (BlockTextLike & {
        id?: string;
      })[],
    [editor],
  );

  const emitCommittedProjection = useCallback(
    (collabGeneration: number, collabSeq: number) => {
      if (readOnlyRef.current) return;
      const nextMarkdown = serializeEditorToMerakMarkdown(editor);
      if (nextMarkdown.includes("](blob:")) return;
      lastEmittedMarkdownRef.current = nextMarkdown;
      if (onCollabProjectRef.current) {
        onCollabProjectRef.current(nextMarkdown, { collabGeneration, collabSeq });
      } else {
        onChangeRef.current(nextMarkdown);
      }
    },
    [editor],
  );

  const flushScheduledProjection = useCallback(() => {
    if (projectionDebounceTimerRef.current !== null) {
      clearTimeout(projectionDebounceTimerRef.current);
      projectionDebounceTimerRef.current = null;
    }
    if (projectionMaxWaitTimerRef.current !== null) {
      clearTimeout(projectionMaxWaitTimerRef.current);
      projectionMaxWaitTimerRef.current = null;
    }
    if (!pendingLocalProjectionRef.current || !lastCommittedSeqRef.current) return;
    const { collabGeneration, seq } = lastCommittedSeqRef.current;
    pendingLocalProjectionRef.current = false;
    emitCommittedProjection(collabGeneration, seq);
  }, [emitCommittedProjection]);

  const scheduleCommittedProjection = useCallback(
    (collabGeneration: number, seq: number) => {
      lastCommittedSeqRef.current = { collabGeneration, seq };
      if (!pendingLocalProjectionRef.current) return;

      if (projectionDebounceTimerRef.current !== null) {
        clearTimeout(projectionDebounceTimerRef.current);
      }
      projectionDebounceTimerRef.current = setTimeout(() => {
        projectionDebounceTimerRef.current = null;
        flushScheduledProjection();
      }, 1_500);

      if (projectionMaxWaitTimerRef.current === null) {
        projectionMaxWaitTimerRef.current = setTimeout(() => {
          projectionMaxWaitTimerRef.current = null;
          flushScheduledProjection();
        }, 8_000);
      }
    },
    [flushScheduledProjection],
  );

  // In CRDT mode, connect the Yjs provider once the BlockNote editor is mounted so seed/remote sync has zero race conditions.
  useEffect(() => {
    if (!collabProvider) {
      setIsCollabSynced(true);
      setIsCollabReady(true);
      return;
    }
    setIsCollabSynced(collabProvider.synced || collabProvider.warmFromCache);
    setIsCollabReady(collabProvider.readyForEdit);
    collabProvider.connect({
      onWarmCacheLoaded: () => {
        setIsCollabSynced(true);
        syncTocHeadingsImmediate();
      },
      onSeedNeeded: ({ collabGeneration, contentVersion, seedContent, serverReadOnly }) => {
        isHydratingRef.current = true;
        const baselineMarkdown = seedContent ?? nodeContentRef.current;
        const seedFn = () => {
          const nextBlocks = parseMerakMarkdownToBlocks(editor, baselineMarkdown);
          replaceBlocksWithoutHistory(nextBlocks);
          lastEmittedMarkdownRef.current = baselineMarkdown;
        };
        try {
          if (readOnlyRef.current || serverReadOnly) {
            collabProvider.runLocalHydration(seedFn);
          } else {
            collabProvider.runSeeding(seedFn, collabGeneration, contentVersion);
          }
          syncTocHeadings();
        } finally {
          queueMicrotask(() => {
            isHydratingRef.current = false;
          });
        }
      },
      onReadyForEditChange: (ready) => {
        setIsCollabReady(ready);
      },
      onSynced: (info) => {
        setIsCollabSynced(true);
        syncTocHeadingsImmediate();
        if (!info.hadPendingOffline && !userHasEditedRef.current) {
          yUndoPluginKey.getState(editor.prosemirrorState)?.undoManager?.clear();
          undoCaptureStartAtRef.current = 0;
          lastEditKindRef.current = null;
        }
        const writable = !readOnlyRef.current && !info.isLocked && info.role !== "viewer";
        if (info.hadPendingOffline && writable) {
          pendingLocalProjectionRef.current = true;
        }
        // Catch up any unprojected committed Yjs edits using BlockNote's canonical Markdown serializer.
        if (writable && !info.needsSeed && info.latestSeq > info.projectedSeq) {
          emitCommittedProjection(info.collabGeneration, info.latestSeq);
        }
      },
      onCommittedSeq: ({ collabGeneration, seq }) => {
        scheduleCommittedProjection(collabGeneration, seq);
      },
      onRemoteUpdateApplied: ({ collabGeneration, seq }) => {
        syncTocHeadings();
        if (pendingLocalProjectionRef.current && !readOnlyRef.current) {
          scheduleCommittedProjection(collabGeneration, seq);
        }
      },
    });
    if (collabProvider.warmFromCache) {
      syncTocHeadingsImmediate();
    }
    return () => {
      flushScheduledProjection();
    };
  }, [
    collabProvider,
    editor,
    emitCommittedProjection,
    flushScheduledProjection,
    replaceBlocksWithoutHistory,
    scheduleCommittedProjection,
    syncTocHeadings,
    syncTocHeadingsImmediate,
  ]);

  // Fallback hydration for standalone/offline non-CRDT rendering.
  useEffect(() => {
    if (collabProvider) return;
    if (
      hydratedNodeIdRef.current === node.id &&
      node.content === lastEmittedMarkdownRef.current
    ) {
      syncTocHeadings();
      return;
    }
    hydratedNodeIdRef.current = node.id;
    isHydratingRef.current = true;
    try {
      const nextBlocks = parseMerakMarkdownToBlocks(editor, node.content);
      replaceBlocksWithoutHistory(nextBlocks);
      lastEmittedMarkdownRef.current = node.content;
      syncTocHeadings();
    } finally {
      queueMicrotask(() => {
        isHydratingRef.current = false;
      });
    }
  }, [collabProvider, editor, node.id, node.content, replaceBlocksWithoutHistory, syncTocHeadings]);

  const handleEditorChange = useCallback(() => {
    if (isHydratingRef.current || collabProvider?.applyingRemote) {
      syncTocHeadings();
      return;
    }
    if (effectiveReadOnly) return;
    userHasEditedRef.current = true;

    const isYjsUndoRedo = collabProvider
      ? Boolean(ySyncPluginKey.getState(editor.prosemirrorState)?.isUndoRedoOperation)
      : false;

    if (!isAutoConvertingMathRef.current && !suppressMathAutoConvertRef.current && !isYjsUndoRedo) {
      const cursor = editor.getTextCursorPosition();
      const cursorBlock = cursor?.block;
      if (
        cursorBlock &&
        cursorBlock.type !== "codeBlock" &&
        cursorBlock.type !== "merakBlockEquation" &&
        Array.isArray(cursorBlock.content)
      ) {
        let converted = false;
        const nextContent: unknown[] = [];
        for (const item of cursorBlock.content) {
          if (
            !converted &&
            item &&
            typeof item === "object" &&
            (item as { type?: unknown }).type === "text" &&
            typeof (item as { text?: unknown }).text === "string"
          ) {
            const textItem = item as { type: "text"; text: string; styles?: Record<string, unknown> };
            const match = findInlineMathMatchInText(textItem.text);
            if (match) {
              const before = textItem.text.slice(0, match.start);
              const after = textItem.text.slice(match.end);
              const styles = textItem.styles ?? {};
              if (before.length > 0) {
                nextContent.push({ type: "text", text: before, styles });
              }
              nextContent.push({
                type: "merakEquation",
                props: { latex: match.latex },
              });
              if (after.length > 0) {
                nextContent.push({ type: "text", text: after, styles });
              }
              converted = true;
              continue;
            }
          }
          nextContent.push(item);
        }

        if (converted) {
          stopUndoCapturing();
          isAutoConvertingMathRef.current = true;
          try {
            editor.updateBlock(cursorBlock.id, {
              content: nextContent as Parameters<typeof editor.updateBlock>[1]["content"],
            });
            queueMicrotask(() => {
              isAutoConvertingMathRef.current = false;
              stopUndoCapturing();
              try {
                editor.setTextCursorPosition(cursorBlock.id, "end");
                editor.focus();
              } catch {
                // Ignore if block was removed before microtask runs.
              }
            });
          } catch {
            isAutoConvertingMathRef.current = false;
          }
        }
      }
    }

    syncTocHeadings();
    if (collabProvider) {
      // In CRDT mode Yjs transmits live binary deltas directly; defer full Markdown serialization until idle/save.
      pendingLocalProjectionRef.current = true;
      collabProvider.reportEditing();
      return;
    }

    const nextMarkdown = serializeEditorToMerakMarkdown(editor);
    // Never persist transient blob: preview URLs while an optimistic image upload is still in flight.
    if (!nextMarkdown.includes("](blob:") && nextMarkdown !== lastEmittedMarkdownRef.current) {
      lastEmittedMarkdownRef.current = nextMarkdown;
      onEditActivityRef.current?.();
      onChangeRef.current(nextMarkdown);
    }
  }, [collabProvider, editor, effectiveReadOnly, stopUndoCapturing, syncTocHeadings]);

  const insertAndUploadImageFiles = useCallback(
    async (files: readonly File[]) => {
      if (effectiveReadOnly || files.length === 0) return;

      const cursorBlock = editor.getTextCursorPosition()?.block ?? editor.document.at(-1);
      if (!cursorBlock) return;

      // In CRDT mode, upload first so transient blob: URLs never enter shared Yjs state.
      if (collabProvider) {
        let anchorBlockId = cursorBlock.id;
        let insertedAny = false;
        for (let i = 0; i < files.length; i += 1) {
          const file = files[i];
          if (!file) continue;
          try {
            const media = await onUploadMediaRef.current(file);
            const blockSpec: MerakPartialBlock = {
              type: "image",
              props: {
                url: formatMediaUrl(media),
                name: media.filename || file.name || "pasted-image.png",
                caption: "",
              },
            };
            const anchorBlock = editor.getBlock(anchorBlockId) ?? editor.document.at(-1);
            if (!anchorBlock) continue;
            let insertedId: string | undefined;
            if (
              i === 0 &&
              anchorBlock.type === "paragraph" &&
              extractBlockPlainText(anchorBlock).trim() === ""
            ) {
              editor.updateBlock(anchorBlock.id, blockSpec);
              insertedId = anchorBlock.id;
            } else {
              const result = editor.insertBlocks([blockSpec], anchorBlock.id, "after");
              insertedId = result[0]?.id;
            }
            if (insertedId) {
              anchorBlockId = insertedId;
              insertedAny = true;
            }
          } catch {
            toast.error("Image upload failed");
          }
        }
        if (insertedAny) {
          const lastDocBlock = editor.document.at(-1);
          if (lastDocBlock && lastDocBlock.id === anchorBlockId) {
            const insertedTrailing = editor.insertBlocks(
              [{ type: "paragraph" }],
              anchorBlockId,
              "after",
            );
            const trailingId = insertedTrailing[0]?.id;
            if (trailingId) {
              try {
                editor.setTextCursorPosition(trailingId, "start");
              } catch {
                // Ignore focus restoration errors if unmounted during async paste.
              }
            }
          }
        }
        return;
      }

      const insertedEntries: { blockId: string; previewUrl: string; file: File }[] = [];
      let anchorBlockId = cursorBlock.id;

      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        if (!file) continue;
        const previewUrl = URL.createObjectURL(file);
        const fileName = file.name || "pasted-image.png";
        const blockSpec: MerakPartialBlock = {
          type: "image",
          props: {
            url: previewUrl,
            name: fileName,
            caption: "",
          },
        };

        let insertedId: string | undefined;
        const anchorBlock = editor.getBlock(anchorBlockId);
        if (
          i === 0 &&
          anchorBlock &&
          anchorBlock.type === "paragraph" &&
          extractBlockPlainText(anchorBlock).trim() === ""
        ) {
          editor.updateBlock(anchorBlock.id, blockSpec);
          insertedId = anchorBlock.id;
        } else {
          const result = editor.insertBlocks([blockSpec], anchorBlockId, "after");
          insertedId = result[0]?.id;
        }

        if (insertedId) {
          anchorBlockId = insertedId;
          markImageBlockUploading(insertedId, previewUrl);
          insertedEntries.push({ blockId: insertedId, previewUrl, file });
        } else {
          URL.revokeObjectURL(previewUrl);
        }
      }

      if (insertedEntries.length === 0) return;

      const lastDocBlock = editor.document.at(-1);
      if (lastDocBlock && lastDocBlock.id === anchorBlockId) {
        const insertedTrailing = editor.insertBlocks([{ type: "paragraph" }], anchorBlockId, "after");
        const trailingId = insertedTrailing[0]?.id;
        if (trailingId) {
          try {
            editor.setTextCursorPosition(trailingId, "start");
          } catch {
            // Ignore focus restoration errors if unmounted during async paste.
          }
        }
      }

      await Promise.all(
        insertedEntries.map(async ({ blockId, previewUrl, file }) => {
          try {
            const media = await onUploadMediaRef.current(file);
            const existing = editor.getBlock(blockId);
            if (existing && existing.type === "image") {
              editor.updateBlock(blockId, {
                props: {
                  url: formatMediaUrl(media),
                  name: media.filename,
                },
              });
            }
          } catch {
            const existing = editor.getBlock(blockId);
            if (
              existing &&
              existing.type === "image" &&
              existing.props.url === previewUrl
            ) {
              editor.removeBlocks([blockId]);
            }
            toast.error("Image upload failed");
          } finally {
            clearImageBlockUploading(blockId);
            window.setTimeout(() => URL.revokeObjectURL(previewUrl), 250);
          }
        }),
      );
    },
    [collabProvider, editor, effectiveReadOnly],
  );

  // Intercept paste and drop in the native capture phase so ProseMirror's built-in file handler never inserts a duplicate block.
  useEffect(() => {
    const scrollEl = editorScrollRef.current;
    if (!scrollEl) return;

    const handleNativePaste = (event: ClipboardEvent) => {
      if (readOnly) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, [data-merak-comments="true"], [data-merak-equation-popover="true"], [data-merak-code-lang-popover="true"]',
        )
      ) {
        return;
      }

      const cursorBlock = editor.getTextCursorPosition()?.block;
      if (cursorBlock?.type === "codeBlock") return;

      const imageFiles = extractImageFilesFromDataTransfer(event.clipboardData);
      if (imageFiles.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        void insertAndUploadImageFiles(imageFiles);
        return;
      }

      const rawPlainText = event.clipboardData?.getData("text/plain") ?? "";
      const rawHtml = event.clipboardData?.getData("text/html") ?? "";

      const insertPastedBlocks = (blocksToInsert: MerakPartialBlock[]) => {
        if (blocksToInsert.length === 0) return;
        const anchor = cursorBlock ?? editor.document.at(-1);
        if (!anchor) return;
        stopUndoCapturing();
        let inserted: ReturnType<typeof editor.insertBlocks>;
        if (
          anchor.type === "paragraph" &&
          extractBlockPlainText(anchor).trim() === "" &&
          (!anchor.children || anchor.children.length === 0)
        ) {
          const result = editor.replaceBlocks([anchor.id], blocksToInsert);
          inserted = result.insertedBlocks;
        } else {
          inserted = editor.insertBlocks(blocksToInsert, anchor.id, "after");
        }
        queueMicrotask(() => {
          stopUndoCapturing();
          const lastInserted = inserted[inserted.length - 1];
          if (lastInserted) {
            try {
              editor.setTextCursorPosition(lastInserted.id, "end");
              editor.focus();
            } catch {
              editor.focus();
            }
          }
        });
      };

      const cachedBlocks = getMerakBlockClipboard();
      if (
        cachedBlocks &&
        cachedBlocks.blocks.length > 0 &&
        rawPlainText === cachedBlocks.markdown
      ) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        insertPastedBlocks(cloneBlocksForDuplicate(cachedBlocks.blocks) as MerakPartialBlock[]);
        return;
      }

      const plainText = rawPlainText.trim();
      if (plainText && DIRECT_IMAGE_URL_REGEX.test(plainText)) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const filename = plainText.split("/").pop()?.split(/[?#]/)[0] || "image";
        const imageBlock: MerakPartialBlock = {
          type: "image",
          props: { url: plainText, name: filename, caption: "" },
        };
        insertPastedBlocks([imageBlock]);
        return;
      }

      // Preserve KaTeX equations when pasting rendered HTML copied from ChatGPT/DeepSeek/Wikipedia/Notion.
      if (rawHtml && rawHtml.includes("application/x-tex")) {
        const convertedHtml = convertKatexHtmlToMerakEquations(rawHtml);
        if (convertedHtml) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          stopUndoCapturing();
          editor.pasteHTML(convertedHtml);
          queueMicrotask(() => {
            stopUndoCapturing();
          });
          return;
        }
      }

      // Parse pasted Markdown containing LaTeX math ($$...$$, $...$, \[...\], \(...\)) or Merak directives
      // through Merak's math-safe parser so CommonMark never strips underscores inside formulas.
      if (!rawHtml && rawPlainText && hasMerakRichMarkdownSyntax(rawPlainText)) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const normalized = normalizeLatexDelimitersInMarkdown(rawPlainText);
        const parsedBlocks = parseMerakMarkdownToBlocks(editor, normalized);
        insertPastedBlocks(parsedBlocks);
        return;
      }

      // Isolate standard BlockNote pastes as their own undo step.
      stopUndoCapturing();
      queueMicrotask(() => {
        stopUndoCapturing();
      });
    };

    const handleNativeDrop = (event: DragEvent) => {
      setIsImageDragOver(false);
      if (readOnly) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-slot="popover-content"], .merak-file-panel')) return;
      const imageFiles = extractImageFilesFromDataTransfer(event.dataTransfer);
      if (imageFiles.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      void insertAndUploadImageFiles(imageFiles);
    };

    scrollEl.addEventListener("paste", handleNativePaste, { capture: true });
    scrollEl.addEventListener("drop", handleNativeDrop, { capture: true });
    return () => {
      scrollEl.removeEventListener("paste", handleNativePaste, { capture: true });
      scrollEl.removeEventListener("drop", handleNativeDrop, { capture: true });
    };
  }, [editor, insertAndUploadImageFiles, readOnly, stopUndoCapturing]);

  const handleEditorClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest<HTMLAnchorElement>(".bn-editor a[href]");
    if (!anchor) return;
    const rawHref = anchor.getAttribute("href")?.trim();
    if (!rawHref) return;
    if (
      rawHref.startsWith("#") ||
      rawHref.startsWith("/api/") ||
      rawHref.startsWith("/ui-sdk/") ||
      /^(?:https?:|mailto:|tel:|ftp:)/i.test(rawHref)
    ) {
      return;
    }
    // Prevent broken relative file links (e.g. "../src/foo.py") from opening duplicate Merak SPA tabs.
    event.preventDefault();
    event.stopPropagation();
    toast.info(`Relative link "${rawHref}" is not available in Merak`);
  }, []);

  const handleEditorDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (readOnly) return;
      const hasFiles = Array.from(event.dataTransfer?.types ?? []).includes("Files");
      if (!hasFiles) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-slot="popover-content"], .merak-file-panel')) return;
      event.preventDefault();
      if (!isImageDragOver) {
        setIsImageDragOver(true);
      }
    },
    [isImageDragOver, readOnly],
  );

  const handleEditorDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setIsImageDragOver(false);
  }, []);

  const handleEditorKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.nativeEvent.isComposing) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, [data-merak-comments="true"], [data-merak-equation-popover="true"], [data-merak-code-lang-popover="true"]',
        )
      ) {
        return;
      }

      const mod = event.metaKey || event.ctrlKey;
      const lowerKey = event.key.toLowerCase();
      const isLatinKey = /^[a-z]$/.test(lowerKey);
      const isUndoKey = lowerKey === "z" || (!isLatinKey && event.code === "KeyZ");
      const isRedoYKey = lowerKey === "y" || (!isLatinKey && event.code === "KeyY");
      const isCutKey = lowerKey === "x" || (!isLatinKey && event.code === "KeyX");

      if (mod && !event.altKey && (isUndoKey || (isRedoYKey && !event.shiftKey))) {
        event.preventDefault();
        event.stopPropagation();
        if (!effectiveReadOnly) {
          const isRedo = (isUndoKey && event.shiftKey) || isRedoYKey;
          runEditorUndoRedo(isRedo ? "redo" : "undo");
        }
        return;
      }

      if (mod && !event.altKey && !event.shiftKey && isCutKey && !effectiveReadOnly) {
        const marqueeIds = selectionControlRef.current.selectedIds;
        if (marqueeIds.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          void handleBatchCutRef.current(marqueeIds);
          return;
        }

        const pmSel = editor.prosemirrorState.selection;
        const isNodeSelection = "node" in pmSel && Boolean((pmSel as { node?: unknown }).node);
        if (pmSel.empty || isNodeSelection) {
          const cursorBlock = editor.getTextCursorPosition()?.block;
          if (!cursorBlock) return;
          // Inside a code block with a collapsed caret, avoid cutting the whole multi-line block unexpectedly.
          if (pmSel.empty && cursorBlock.type === "codeBlock") {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          const isEmptyLeafParagraph =
            cursorBlock.type === "paragraph" &&
            extractBlockPlainText(cursorBlock).trim() === "" &&
            (!cursorBlock.children || cursorBlock.children.length === 0);
          if (isEmptyLeafParagraph) {
            if (editor.document.length > 1) {
              editor.removeBlocks([cursorBlock.id]);
              editor.focus();
            }
            return;
          }
          void handleBatchCutRef.current([cursorBlock.id]);
          return;
        }
      }

      if (readOnly) return;

      // Create natural undo boundaries in Y.UndoManager (which otherwise merges all continuous
      // typing, Enter, Backspace, and cursor jumps as long as gaps are < 500ms).
      if (collabProvider) {
        if (
          event.key === "Enter" ||
          event.key === "ArrowUp" ||
          event.key === "ArrowDown" ||
          event.key === "ArrowLeft" ||
          event.key === "ArrowRight" ||
          event.key === "Home" ||
          event.key === "End" ||
          event.key === "PageUp" ||
          event.key === "PageDown"
        ) {
          stopUndoCapturing();
        } else if (event.key === "Backspace" || event.key === "Delete") {
          if (lastEditKindRef.current !== "delete") {
            stopUndoCapturing();
          }
          lastEditKindRef.current = "delete";
          if (undoCaptureStartAtRef.current === 0) {
            undoCaptureStartAtRef.current = Date.now();
          } else if (Date.now() - undoCaptureStartAtRef.current >= 2_500) {
            stopUndoCapturing();
            lastEditKindRef.current = "delete";
            undoCaptureStartAtRef.current = Date.now();
          }
        } else if (!mod && !event.altKey && event.key.length === 1) {
          if (lastEditKindRef.current === "delete") {
            stopUndoCapturing();
          }
          const now = Date.now();
          if (undoCaptureStartAtRef.current > 0 && now - undoCaptureStartAtRef.current >= 2_500) {
            stopUndoCapturing();
          }
          if (undoCaptureStartAtRef.current === 0) {
            undoCaptureStartAtRef.current = now;
          }
          lastEditKindRef.current = "insert";
          if (
            event.key === "." ||
            event.key === "!" ||
            event.key === "?" ||
            event.key === "。" ||
            event.key === "！" ||
            event.key === "？"
          ) {
            queueMicrotask(() => {
              stopUndoCapturing();
            });
          }
        }
      }

      if (mod && event.shiftKey && lowerKey === "m") {
        const blockId = editor.getTextCursorPosition()?.block?.id;
        if (blockId) {
          event.preventDefault();
          event.stopPropagation();
          handleRequestCommentBlock(blockId);
        }
        return;
      }

      if (event.key !== "Enter" && event.key !== " ") return;
      const cursor = editor.getTextCursorPosition();
      const block = cursor?.block;
      if (!block || block.type !== "paragraph") return;
      if (extractBlockPlainText(block).trim() !== "$$") return;

      event.preventDefault();
      event.stopPropagation();
      stopUndoCapturing();
      markBlockEquationAutoOpen(block.id);
      editor.updateBlock(block.id, {
        type: "merakBlockEquation",
        props: { latex: "" },
      });
      queueMicrotask(() => {
        stopUndoCapturing();
      });
    },
    [collabProvider, editor, effectiveReadOnly, handleRequestCommentBlock, readOnly, runEditorUndoRedo, stopUndoCapturing],
  );

  // Split Y.UndoManager capture groups on pointer clicks (cursor repositioning) and IME boundaries.
  useEffect(() => {
    const scrollEl = editorScrollRef.current;
    if (!scrollEl || !collabProvider) return;
    const handlePointerDown = () => {
      stopUndoCapturing();
    };
    const handleCompositionStart = () => {
      stopUndoCapturing();
    };
    const handleCompositionEnd = () => {
      queueMicrotask(() => {
        stopUndoCapturing();
      });
    };
    scrollEl.addEventListener("pointerdown", handlePointerDown, true);
    scrollEl.addEventListener("compositionstart", handleCompositionStart, true);
    scrollEl.addEventListener("compositionend", handleCompositionEnd, true);
    return () => {
      scrollEl.removeEventListener("pointerdown", handlePointerDown, true);
      scrollEl.removeEventListener("compositionstart", handleCompositionStart, true);
      scrollEl.removeEventListener("compositionend", handleCompositionEnd, true);
    };
  }, [collabProvider, stopUndoCapturing]);

  // Global Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z / Cmd/Ctrl+Y fallback so undo/redo still works
  // right after side-menu, toolbar, equation-popover, or marquee actions leave focus on document.body.
  useEffect(() => {
    const handleWindowUndoRedo = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) return;

      const lowerKey = event.key.toLowerCase();
      const isLatinKey = /^[a-z]$/.test(lowerKey);
      const isUndoKey = lowerKey === "z" || (!isLatinKey && event.code === "KeyZ");
      const isRedoYKey = lowerKey === "y" || (!isLatinKey && event.code === "KeyY");
      if (!isUndoKey && !(isRedoYKey && !event.shiftKey)) return;

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.closest(
            '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], dialog[open], [data-merak-comments="true"], [data-merak-equation-popover="true"], [data-merak-code-lang-popover="true"]',
          ))
      ) {
        return;
      }

      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT" ||
          (activeEl.isContentEditable && !editorScrollRef.current?.contains(activeEl)))
      ) {
        return;
      }

      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], dialog[open]',
        )
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (!effectiveReadOnly) {
        const isRedo = (isUndoKey && event.shiftKey) || isRedoYKey;
        runEditorUndoRedo(isRedo ? "redo" : "undo");
      }
    };

    window.addEventListener("keydown", handleWindowUndoRedo);
    return () => {
      window.removeEventListener("keydown", handleWindowUndoRedo);
    };
  }, [effectiveReadOnly, runEditorUndoRedo]);

  // Route browser/system historyUndo & historyRedo (e.g. macOS Edit menu, Safari/iOS undo)
  // through BlockNote/Yjs undo instead of native contenteditable DOM mutations.
  useEffect(() => {
    const scrollEl = editorScrollRef.current;
    if (!scrollEl) return;
    const handleBeforeInput = (event: InputEvent) => {
      if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        !target?.closest(".ProseMirror") ||
        target.closest(
          'input, textarea, [data-merak-comments="true"], [data-merak-equation-popover="true"], [data-merak-code-lang-popover="true"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!effectiveReadOnly) {
        runEditorUndoRedo(event.inputType === "historyRedo" ? "redo" : "undo");
      }
    };
    scrollEl.addEventListener("beforeinput", handleBeforeInput, true);
    return () => {
      scrollEl.removeEventListener("beforeinput", handleBeforeInput, true);
    };
  }, [effectiveReadOnly, runEditorUndoRedo]);

  const handleSave = useCallback(async () => {
    if (!onSaveRef.current || effectiveReadOnly) return;
    if (collabProvider) {
      if (!isCollabReadyRef.current || collabProvider.generation === null) {
        return;
      }
      if (!collabProvider.isOnline) {
        toast.info("Reconnecting — changes will sync automatically once online");
        return;
      }
      if (collabProvider.hasPendingUpdates) {
        const acked = await collabProvider.waitForPendingAck(3_000);
        if (!acked) {
          toast.info("Waiting for live sync — changes will save once reconnected");
          return;
        }
      }
      const nextMarkdown = serializeEditorToMerakMarkdown(editor);
      if (nextMarkdown.includes("](blob:")) return;
      lastEmittedMarkdownRef.current = nextMarkdown;
      pendingLocalProjectionRef.current = false;
      if (collabProvider.seq > 0) {
        await onSaveRef.current(nextMarkdown, {
          collabGeneration: collabProvider.generation,
          collabSeq: collabProvider.seq,
        });
      }
      return;
    }
    const nextMarkdown = serializeEditorToMerakMarkdown(editor);
    if (nextMarkdown.includes("](blob:")) return;
    lastEmittedMarkdownRef.current = nextMarkdown;
    await onSaveRef.current(nextMarkdown);
  }, [collabProvider, editor, effectiveReadOnly]);

  useGlobalSaveShortcut(Boolean(onSave) && !effectiveReadOnly, handleSave);

  const renderSideMenu = useCallback(
    () => (
      <MerakSideMenu
        onActiveBlockChange={setActiveHandleBlockId}
        onCommentBlock={handleRequestCommentBlock}
      />
    ),
    [handleRequestCommentBlock],
  );

  const sideMenuFloatingOptions = useMemo(
    () => ({
      useFloatingOptions: {
        middleware: [
          {
            name: "merakAlignSideMenu",
            fn({
              elements,
              rects,
            }: {
              elements: { reference?: unknown; floating?: unknown };
              rects: { reference: { height: number }; floating: { height: number } };
            }) {
              const refNode =
                elements.reference instanceof HTMLElement
                  ? elements.reference
                  : (elements.reference as { contextElement?: unknown } | undefined)?.contextElement;
              let targetHeight = 28;
              if (rects.reference.height <= 48) {
                targetHeight = Math.max(28, Math.round(rects.reference.height));
              } else if (refNode instanceof HTMLElement) {
                const heading = refNode.querySelector<HTMLElement>(
                  '.bn-block-content[data-content-type="heading"]',
                );
                if (heading) {
                  const level = heading.getAttribute("data-level");
                  targetHeight =
                    level === "2" ? 35 : level === "3" ? 30 : level === "4" ? 28 : 43;
                }
              }
              if (elements.floating instanceof HTMLElement) {
                elements.floating.style.setProperty(
                  "--merak-side-menu-height",
                  `${targetHeight}px`,
                );
              }
              return {};
            },
          },
        ],
      },
    }),
    [],
  );

  const createAndInsertChildBlock = useCallback(
    async (type: NodeType, defaultTitle: string) => {
      if (readOnly) return;
      const created = await onCreateChildRef.current({ type, title: defaultTitle });
      insertOrUpdateBlockForSlashMenu(editor, {
        type: "merakChild",
        props: {
          nodeId: created.id,
          nodeType: created.type,
          title: created.title,
        },
      });
    },
    [editor, readOnly],
  );

  const handleConfirmEmbed = useCallback(() => {
    const trimmedId = embedNodeId.trim();
    if (!trimmedId) return;
    const clamped = clampEmbedHeight(embedHeight);
    insertOrUpdateBlockForSlashMenu(editor, {
      type: "merakEmbed",
      props: {
        nodeId: trimmedId,
        height: String(clamped),
      },
    });
    setEmbedNodeId("");
    setEmbedHeight(String(DEFAULT_EMBED_HEIGHT));
    setEmbedDialogOpen(false);
  }, [editor, embedHeight, embedNodeId]);

  const getCustomSlashMenuItems = useCallback(
    async (query: string): Promise<DefaultReactSuggestionItem[]> => {
      const defaultItems = getDefaultReactSlashMenuItems(editor);
      const multiColumnItems = getMultiColumnSlashMenuItems(editor).map((item) => ({
        ...item,
        aliases: [...(item.aliases ?? []), "columns", "side by side", "horizontal", "分栏", "并排"],
      }));
      const merakItems: DefaultReactSuggestionItem[] = [
        {
          title: "Subfolder",
          subtext: "Create and link a nested workspace folder",
          aliases: ["subfolder", "folder", "dir", "directory", "文件夹", "子文件夹"],
          group: "Merak",
          icon: <Folder size={16} />,
          onItemClick: () => {
            void createAndInsertChildBlock("folder", "Untitled Folder");
          },
        },
        {
          title: "Subpage",
          subtext: "Create and link a nested Markdown document",
          aliases: ["subpage", "page", "doc", "child"],
          group: "Merak",
          icon: <FileText size={16} />,
          onItemClick: () => {
            void createAndInsertChildBlock("doc", "Untitled Page");
          },
        },
        {
          title: "Sub-Excalidraw",
          subtext: "Create and link a nested Excalidraw whiteboard",
          aliases: ["sub-excalidraw", "excalidraw", "whiteboard", "diagram"],
          group: "Merak",
          icon: <PenTool size={16} />,
          onItemClick: () => {
            void createAndInsertChildBlock("excalidraw", "Untitled Whiteboard");
          },
        },
        {
          title: "Sub-HTML Artifact",
          subtext: "Create and link a sandboxed interactive HTML artifact",
          aliases: ["sub-html", "html", "artifact", "widget"],
          group: "Merak",
          icon: <Blocks size={16} />,
          onItemClick: () => {
            void createAndInsertChildBlock("html", "Untitled Artifact");
          },
        },
        {
          title: "Sub-Canvas",
          subtext: "Create and link a nested JSON Canvas 1.0 board",
          aliases: ["sub-canvas", "canvas", "board"],
          group: "Merak",
          icon: <Network size={16} />,
          onItemClick: () => {
            void createAndInsertChildBlock("canvas", "Untitled Canvas");
          },
        },
        {
          title: "Embed Node",
          subtext: "Embed an inline live preview of another Merak node",
          aliases: ["embed", "include", "preview"],
          group: "Merak",
          icon: <Link2 size={16} />,
          onItemClick: () => {
            setEmbedDialogOpen(true);
          },
        },
        {
          title: "Block equation",
          subtext: "Display a standalone LaTeX equation block ($$)",
          aliases: ["equation", "math", "latex", "tex", "formula", "block equation", "公式", "公式区块"],
          group: "Math",
          icon: <Sigma size={16} />,
          onItemClick: () => {
            const inserted = insertOrUpdateBlockForSlashMenu(editor, {
              type: "merakBlockEquation",
              props: { latex: "" },
            });
            if (inserted?.id) {
              markBlockEquationAutoOpen(inserted.id);
            }
          },
        },
        {
          title: "Inline equation",
          subtext: "Insert an inline LaTeX math expression ($...$)",
          aliases: ["inline equation", "inline math", "math", "equation", "latex", "tex", "formula", "行内公式"],
          group: "Math",
          icon: <Radical size={16} />,
          onItemClick: () => {
            markNextInlineEquationAutoOpen();
            editor.insertInlineContent([
              { type: "merakEquation", props: { latex: "" } },
              " ",
            ]);
          },
        },
      ];

      return filterSuggestionItems([...merakItems, ...multiColumnItems, ...defaultItems], query);
    },
    [createAndInsertChildBlock, editor],
  );

  const handleBatchCopy = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      const blocks = ids
        .map((id) => editor.getBlock(id))
        .filter((b): b is NonNullable<typeof b> => b !== undefined);
      if (blocks.length === 0) return;
      const markdown = serializeEditorToMerakMarkdown(
        editor,
        blocks as unknown as readonly Record<string, unknown>[],
      );
      try {
        setMerakBlockClipboard(markdown, blocks);
        await navigator.clipboard.writeText(markdown);
        toast.success(`Copied ${blocks.length} ${blocks.length === 1 ? "block" : "blocks"}`);
      } catch {
        toast.error("Unable to copy blocks to clipboard");
      }
    },
    [editor],
  );

  const handleBatchCut = useCallback(
    async (ids: string[]) => {
      if (effectiveReadOnly || ids.length === 0) return;
      const blocks = ids
        .map((id) => editor.getBlock(id))
        .filter((b): b is NonNullable<typeof b> => b !== undefined);
      if (blocks.length === 0) return;
      const markdown = serializeEditorToMerakMarkdown(
        editor,
        blocks as unknown as readonly Record<string, unknown>[],
      );
      try {
        setMerakBlockClipboard(markdown, blocks);
        await navigator.clipboard.writeText(markdown);
        stopUndoCapturing();
        const idSet = new Set(blocks.map((b) => b.id));
        const remainingTopLevel = editor.document.filter((b) => !idSet.has(b.id));
        if (remainingTopLevel.length === 0) {
          editor.replaceBlocks(
            blocks.map((b) => b.id),
            [{ type: "paragraph" }],
          );
        } else {
          editor.removeBlocks(blocks.map((b) => b.id));
        }
        queueMicrotask(() => {
          stopUndoCapturing();
        });
        selectionControlRef.current.clearSelection();
        editor.focus();
        toast.success(`Cut ${blocks.length} ${blocks.length === 1 ? "block" : "blocks"}`);
      } catch {
        toast.error("Unable to cut blocks to clipboard");
      }
    },
    [editor, effectiveReadOnly, stopUndoCapturing],
  );

  const handleBatchCutRef = useRef(handleBatchCut);
  handleBatchCutRef.current = handleBatchCut;

  const handleBatchDuplicate = useCallback(
    (ids: string[]) => {
      if (readOnly || ids.length === 0) return;
      const blocks = ids
        .map((id) => editor.getBlock(id))
        .filter((b): b is NonNullable<typeof b> => b !== undefined);
      if (blocks.length === 0) return;
      const lastId = blocks[blocks.length - 1]?.id;
      if (!lastId) return;
      const clones = cloneBlocksForDuplicate(blocks) as MerakPartialBlock[];
      stopUndoCapturing();
      const inserted = editor.insertBlocks(clones, lastId, "after");
      queueMicrotask(() => {
        stopUndoCapturing();
      });
      selectionControlRef.current.setSelectedIds(inserted.map((b) => b.id));
    },
    [editor, readOnly, stopUndoCapturing],
  );

  const handleBatchDelete = useCallback(
    (ids: string[]) => {
      if (readOnly || ids.length === 0) return;
      stopUndoCapturing();
      const idSet = new Set(ids);
      const remainingTopLevel = editor.document.filter((b) => !idSet.has(b.id));
      if (remainingTopLevel.length === 0) {
        editor.replaceBlocks(ids, [{ type: "paragraph" }]);
      } else {
        editor.removeBlocks(ids);
      }
      queueMicrotask(() => {
        stopUndoCapturing();
      });
      selectionControlRef.current.clearSelection();
      editor.focus();
    },
    [editor, readOnly, stopUndoCapturing],
  );

  const handleBatchTurnInto = useCallback(
    (ids: string[], targetType: string, props?: Record<string, unknown>) => {
      if (readOnly || ids.length === 0) return;
      stopUndoCapturing();
      for (const id of ids) {
        const block = editor.getBlock(id);
        if (!block || NON_CONVERTIBLE_BLOCK_TYPES.has(block.type)) continue;
        editor.updateBlock(id, {
          type: targetType,
          ...(props ? { props } : {}),
        } as MerakPartialBlock);
      }
      queueMicrotask(() => {
        stopUndoCapturing();
      });
    },
    [editor, readOnly, stopUndoCapturing],
  );

  const marquee = useBlockMarqueeSelection({
    containerRef: editorScrollRef,
    getDocumentBlocks: () => editor.document,
    readOnly,
    nodeId: node.id,
    highlightedBlockId: activeHandleBlockId,
    onCopySelected: handleBatchCopy,
    onCutSelected: handleBatchCut,
    onDuplicateSelected: handleBatchDuplicate,
    onDeleteSelected: handleBatchDelete,
  });

  selectionControlRef.current = {
    selectedIds: marquee.selectedIds,
    setSelectedIds: marquee.setSelectedIds,
    clearSelection: marquee.clearSelection,
  };

  const blockContextValue = useMemo<MarkdownBlockContextValue>(
    () => ({ spaceId: node.spaceId, theme, onOpenNode, resolveNode }),
    [node.spaceId, theme, onOpenNode, resolveNode],
  );

  return (
    <MarkdownBlockContext.Provider value={blockContextValue}>
      <section
        aria-label={`Markdown Editor: ${node.title}`}
        {...stylex.props(styles.root)}
      >
        {headerActionsContainer
          ? createPortal(
              <MarkdownCommentsToolbarButton
                nodeId={node.id}
                readOnly={readOnly}
                displayMode={commentDisplayMode}
                onDisplayModeChange={handleCommentDisplayModeChange}
                theme={theme}
                onSelectThread={setActiveCommentThreadId}
              />,
              headerActionsContainer,
            )
          : null}

        <div {...stylex.props(styles.editorStage)}>
          <div
            ref={editorScrollRef}
            data-merak-editor="markdown"
            data-merak-theme={theme}
            data-merak-doc-font={docAppearance.fontStyle}
            data-merak-doc-small={docAppearance.smallText ? "true" : undefined}
            data-merak-doc-full={docAppearance.fullWidth ? "true" : undefined}
            data-marquee-dragging={marquee.isDragging ? "true" : undefined}
            data-merak-image-drop={isImageDragOver ? "true" : undefined}
            onPointerDown={marquee.handlePointerDown}
            onClickCapture={handleEditorClickCapture}
            onKeyDownCapture={handleEditorKeyDownCapture}
            onDragOver={handleEditorDragOver}
            onDragLeave={handleEditorDragLeave}
            onBlurCapture={(event) => {
              const nextFocused = event.relatedTarget as Node | null;
              if (!nextFocused || !event.currentTarget.contains(nextFocused)) {
                collabProvider?.clearCursor();
              }
            }}
            {...stylex.props(styles.editorScroll)}
          >
          <div
            ref={canvasRef}
            className="merak-editor-canvas"
            data-comment-rail={commentRailActive ? "true" : undefined}
          >
          <div className="merak-page-title-wrap">
            {!readOnly && onUpdateMeta ? (
              <div className="merak-page-title-actions">
                <AddPropertyTrigger
                  existingKeys={Object.keys(node.properties)}
                  onAdd={(propName, propVal) =>
                    onUpdateMeta({
                      propertiesPatch: { [propName]: propVal },
                    })
                  }
                />
              </div>
            ) : null}
            <textarea
              rows={1}
              aria-label="Page title"
              placeholder="New page"
              readOnly={readOnly}
              value={node.title}
              className="merak-page-title-input"
              onChange={(event) => {
                onTitleChange?.(event.target.value.replace(/\r?\n/g, " "));
              }}
              onBlur={() => {
                void onTitleCommit?.();
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void onTitleCommit?.();
                  const firstBlock = editor.document[0];
                  if (firstBlock) {
                    try {
                      editor.setTextCursorPosition(firstBlock.id, "start");
                      editor.focus();
                    } catch {
                      // Ignore if the first block cannot accept a text cursor.
                    }
                  }
                } else if (event.key === "ArrowDown") {
                  const el = event.currentTarget;
                  if (el.selectionStart === el.value.length && el.selectionEnd === el.value.length) {
                    event.preventDefault();
                    const firstBlock = editor.document[0];
                    if (firstBlock) {
                      try {
                        editor.setTextCursorPosition(firstBlock.id, "start");
                        editor.focus();
                      } catch {
                        // Ignore if the first block cannot accept a text cursor.
                      }
                    }
                  }
                }
              }}
            />
            <NodePropertiesBar
              properties={node.properties}
              readOnly={readOnly}
              onPatch={(patch) => onUpdateMeta?.({ propertiesPatch: patch })}
            />
          </div>
          {collabProvider && !isCollabSynced ? (
            <div
              data-slot="merak-collab-skeleton"
              className="merak-doc-skeleton"
              role="status"
              aria-live="polite"
              aria-busy="true"
              aria-label="Syncing live collaboration"
            >
              <div className="merak-doc-skeleton-line" style={{ width: "86%" }} />
              <div className="merak-doc-skeleton-line" style={{ width: "94%" }} />
              <div className="merak-doc-skeleton-line" style={{ width: "68%" }} />
              <div className="merak-doc-skeleton-gap" />
              <div className="merak-doc-skeleton-line" style={{ width: "91%" }} />
              <div className="merak-doc-skeleton-line" style={{ width: "78%" }} />
              <div className="merak-doc-skeleton-line" style={{ width: "52%" }} />
              <div className="merak-doc-skeleton-status">
                <span className="merak-doc-skeleton-dot" aria-hidden="true" />
                <span>Syncing live collaboration…</span>
              </div>
            </div>
          ) : null}

          <div
            className="merak-editor-body"
            data-ready={collabProvider && !isCollabSynced ? "false" : "true"}
          >
          <BlockNoteView
            editor={editor}
            theme={theme}
            editable={!effectiveReadOnly}
            slashMenu={false}
            sideMenu={false}
            filePanel={false}
            onChange={handleEditorChange}
          >
            {!effectiveReadOnly ? (
              <>
                <SideMenuController
                  sideMenu={renderSideMenu}
                  floatingUIOptions={sideMenuFloatingOptions}
                />
                <FilePanelController filePanel={MerakFilePanel} />
                <SuggestionMenuController
                  triggerCharacter="/"
                  getItems={getCustomSlashMenuItems}
                />
              </>
            ) : null}
          </BlockNoteView>
          </div>

          <MarkdownBlockComments
            nodeId={node.id}
            readOnly={readOnly}
            fullWidth={docAppearance.fullWidth}
            displayMode={commentDisplayMode}
            theme={theme}
            docRevision={docRevision}
            getDocumentBlocks={getCommentDocumentBlocks}
            scrollContainerRef={editorScrollRef}
            canvasRef={canvasRef}
            activeThreadId={activeCommentThreadId}
            onActiveThreadIdChange={setActiveCommentThreadId}
            onRailActiveChange={setCommentRailActive}
            commentRequest={commentRequest}
          />
          </div>

          {marquee.marqueeRect && marquee.marqueeRect.width > 0 && marquee.marqueeRect.height > 0 ? (
            <div
              data-slot="merak-marquee"
              aria-hidden="true"
              style={{
                left: marquee.marqueeRect.left,
                top: marquee.marqueeRect.top,
                width: marquee.marqueeRect.width,
                height: marquee.marqueeRect.height,
              }}
              {...stylex.props(styles.marqueeBox)}
            />
          ) : null}

          {marquee.selectedIds.length > 0 && !marquee.isDragging && marquee.anchorRect ? (
            <div
              data-slot="merak-batch-bar"
              role="toolbar"
              aria-label="Selected blocks actions"
              style={{
                left: marquee.anchorRect.left,
                top: marquee.anchorRect.top,
              }}
              {...stylex.props(styles.batchBar)}
            >
              <span {...stylex.props(styles.batchCount)}>
                {marquee.selectedIds.length}{" "}
                {marquee.selectedIds.length === 1 ? "block" : "blocks"}
              </span>

              {!readOnly ? (
                <>
                  <span {...stylex.props(styles.batchDivider)} />

                  <Menu>
                    <MenuTrigger
                      data-variant="ghost"
                      {...stylex.props(styles.batchActionButton)}
                    >
                      <span>Turn into</span>
                      <ChevronDown size={13} />
                    </MenuTrigger>
                    <MenuContent align="start" sideOffset={6} {...stylex.props(styles.batchMenuContent)}>
                      <MenuGroup>
                        <MenuGroupLabel>Turn selected into</MenuGroupLabel>
                        <MenuItem
                          value="turn:paragraph"
                          onSelect={() => handleBatchTurnInto(marquee.selectedIds, "paragraph")}
                        >
                          <MenuItemIcon>
                            <Type size={13} />
                          </MenuItemIcon>
                          <span>Text</span>
                        </MenuItem>
                        <MenuItem
                          value="turn:h1"
                          onSelect={() =>
                            handleBatchTurnInto(marquee.selectedIds, "heading", { level: 1 })
                          }
                        >
                          <MenuItemIcon>
                            <Heading1 size={13} />
                          </MenuItemIcon>
                          <span>Heading 1</span>
                        </MenuItem>
                        <MenuItem
                          value="turn:h2"
                          onSelect={() =>
                            handleBatchTurnInto(marquee.selectedIds, "heading", { level: 2 })
                          }
                        >
                          <MenuItemIcon>
                            <Heading2 size={13} />
                          </MenuItemIcon>
                          <span>Heading 2</span>
                        </MenuItem>
                        <MenuItem
                          value="turn:h3"
                          onSelect={() =>
                            handleBatchTurnInto(marquee.selectedIds, "heading", { level: 3 })
                          }
                        >
                          <MenuItemIcon>
                            <Heading3 size={13} />
                          </MenuItemIcon>
                          <span>Heading 3</span>
                        </MenuItem>
                        <MenuItem
                          value="turn:bullet"
                          onSelect={() => handleBatchTurnInto(marquee.selectedIds, "bulletListItem")}
                        >
                          <MenuItemIcon>
                            <List size={13} />
                          </MenuItemIcon>
                          <span>Bullet List</span>
                        </MenuItem>
                        <MenuItem
                          value="turn:numbered"
                          onSelect={() =>
                            handleBatchTurnInto(marquee.selectedIds, "numberedListItem")
                          }
                        >
                          <MenuItemIcon>
                            <ListOrdered size={13} />
                          </MenuItemIcon>
                          <span>Numbered List</span>
                        </MenuItem>
                        <MenuItem
                          value="turn:check"
                          onSelect={() => handleBatchTurnInto(marquee.selectedIds, "checkListItem")}
                        >
                          <MenuItemIcon>
                            <CheckSquare size={13} />
                          </MenuItemIcon>
                          <span>To-do List</span>
                        </MenuItem>
                        <MenuItem
                          value="turn:quote"
                          onSelect={() => handleBatchTurnInto(marquee.selectedIds, "quote")}
                        >
                          <MenuItemIcon>
                            <Quote size={13} />
                          </MenuItemIcon>
                          <span>Quote</span>
                        </MenuItem>
                        <MenuItem
                          value="turn:code"
                          onSelect={() => handleBatchTurnInto(marquee.selectedIds, "codeBlock")}
                        >
                          <MenuItemIcon>
                            <Code2 size={13} />
                          </MenuItemIcon>
                          <span>Code Block</span>
                        </MenuItem>
                      </MenuGroup>
                    </MenuContent>
                  </Menu>

                  <Button
                    data-variant="ghost"
                    {...stylex.props(styles.batchActionButton)}
                    onClick={() => handleBatchDuplicate(marquee.selectedIds)}
                  >
                    <CopyPlus size={13} />
                    <span>Duplicate</span>
                  </Button>
                </>
              ) : null}

              <Button
                data-variant="ghost"
                {...stylex.props(styles.batchActionButton)}
                onClick={() => void handleBatchCopy(marquee.selectedIds)}
              >
                <Copy size={13} />
                <span>Copy</span>
              </Button>

              {!readOnly ? (
                <Button
                  data-variant="ghost"
                  {...stylex.props(styles.batchActionButton)}
                  onClick={() => void handleBatchCut(marquee.selectedIds)}
                >
                  <Scissors size={13} />
                  <span>Cut</span>
                </Button>
              ) : null}

              {!readOnly ? (
                <Button
                  data-variant="ghost"
                  {...stylex.props(styles.batchDeleteButton)}
                  onClick={() => handleBatchDelete(marquee.selectedIds)}
                >
                  <Trash2 size={13} />
                  <span>Delete</span>
                </Button>
              ) : null}

              <Button
                data-variant="ghost"
                aria-label="Clear block selection"
                {...stylex.props(styles.batchCloseButton)}
                onClick={() => marquee.clearSelection()}
              >
                <X size={13} />
              </Button>
            </div>
          ) : null}
          </div>
          <MarkdownToc
            headings={tocHeadings}
            scrollContainerRef={editorScrollRef}
            theme={theme}
          />
        </div>

        <Dialog open={embedDialogOpen} onOpenChange={setEmbedDialogOpen}>
          <DialogBackdrop {...stylex.props(styles.dialogBackdrop)} />
          <DialogContent {...stylex.props(styles.dialogContent)}>
            <Stack gap="md">
              <Stack gap="xs">
                <DialogTitle {...stylex.props(styles.dialogTitle)}>
                  Embed Merak Node
                </DialogTitle>
                <DialogDescription {...stylex.props(styles.dialogDesc)}>
                  Insert a live <code>::embed&#123;node=&quot;...&quot;&#125;</code> preview block
                  for another document, whiteboard, HTML artifact, or canvas.
                </DialogDescription>
              </Stack>

              <Stack gap="md">
                <Field>
                  <FieldLabel>Target Node ID</FieldLabel>
                  <Input
                    value={embedNodeId}
                    onValueChange={setEmbedNodeId}
                    placeholder="e.g. node_abc123"
                  />
                </Field>

                <Field>
                  <FieldLabel>Height (px)</FieldLabel>
                  <Input
                    type="number"
                    value={embedHeight}
                    onValueChange={setEmbedHeight}
                    placeholder={String(DEFAULT_EMBED_HEIGHT)}
                  />
                </Field>
              </Stack>

              <div {...stylex.props(styles.dialogFooter)}>
                <DialogClose>Cancel</DialogClose>
                <Button
                  data-variant="solid"
                  disabled={embedNodeId.trim().length === 0}
                  onClick={handleConfirmEmbed}
                >
                  Insert Embed
                </Button>
              </div>
            </Stack>
          </DialogContent>
        </Dialog>
      </section>
    </MarkdownBlockContext.Provider>
  );
}

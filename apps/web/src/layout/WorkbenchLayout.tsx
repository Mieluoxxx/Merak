import {
  API_ROUTES,
  type CollabPeerPresence,
  type NodeDetailDto,
  type NodeType,
  type SpaceDto,
  type WsServerEvent,
} from "@merak/shared";
import {
  Badge,
  Button,
  Inline,
  ThemeScope,
  ToastRegion,
  useShortcutHint,
  type ThemeMode,
} from "@merak/ui";
import { colors, font, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Menu, Search, SunMoon, Wifi, WifiOff, X } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { BrandLogo } from "../components/BrandLogo.js";
import {
  useMerakAgentBridge,
  type WorkbenchView,
} from "../features/agent/bridge.js";
import {
  createNode,
  createWsTicket,
  fetchCurrentActor,
  fetchSpaces,
  workspaceQueryKeys,
} from "../features/api/workspace-api.js";
import { AdminAccessPanel } from "../features/auth/AdminAccessPanel.js";
import { McpTokensPanel } from "../features/auth/McpTokensPanel.js";
import { MediaGalleryView } from "../features/gallery/MediaGalleryView.js";
import { CommandPalette } from "../features/search/CommandPalette.js";
import { getCollabColorForUser } from "../lib/collab-provider.js";
import {
  API_BASE_URL,
  EXPLICIT_WS_URL,
  resolveWsBaseUrl,
} from "../lib/runtime-config.js";
import {
  useRealtimeStore,
  useWorkspaceRealtime,
  WorkspaceRealtimeContext,
  type EditingSessionContext,
} from "../lib/ws.js";
import { CollabPresenceBar } from "./CollabPresenceBar.js";
import { Sidebar } from "./Sidebar.js";
import { StaleConflictBanner } from "./StaleConflictBanner.js";
import "./workbench-responsive.css";

const RealtimePresenceSlot = memo(function RealtimePresenceSlot({
  currentUserId,
  onSelectPeer,
}: {
  currentUserId: string | null;
  onSelectPeer: (peer: CollabPeerPresence) => void;
}) {
  const peers = useRealtimeStore((s) => s.activeNodePeers);
  return (
    <CollabPresenceBar
      peers={peers}
      currentUserId={currentUserId}
      onSelectPeer={onSelectPeer}
    />
  );
});

const RealtimeConnectionBadge = memo(function RealtimeConnectionBadge({
  compactLabelClassName,
  compactLabelStyle,
}: {
  compactLabelClassName?: string;
  compactLabelStyle?: React.CSSProperties;
}) {
  const connectionState = useRealtimeStore((s) => s.connectionState);
  return (
    <Badge
      aria-label={
        connectionState === "open"
          ? "Realtime sync: Live"
          : connectionState === "reconnecting"
            ? "Realtime sync: Reconnecting"
            : "Realtime sync: Offline"
      }
      tone={
        connectionState === "open"
          ? "success"
          : connectionState === "reconnecting"
            ? "warning"
            : "neutral"
      }
    >
      {connectionState === "open" ? (
        <Wifi size={12} aria-hidden="true" />
      ) : (
        <WifiOff size={12} aria-hidden="true" />
      )}
      <span className={compactLabelClassName} style={compactLabelStyle}>
        {connectionState === "open"
          ? "Live"
          : connectionState === "reconnecting"
            ? "Reconnecting"
            : "Offline"}
      </span>
    </Badge>
  );
});

const RealtimeConflictBannerSlot = memo(function RealtimeConflictBannerSlot({
  onReloadRemote,
  onDismiss,
}: {
  onReloadRemote: () => Promise<void>;
  onDismiss: () => void;
}) {
  const conflict = useRealtimeStore((s) => s.conflictEvent);
  return (
    <StaleConflictBanner
      conflict={conflict}
      onReloadRemote={onReloadRemote}
      onDismiss={onDismiss}
    />
  );
});

export interface WorkbenchLayoutProps {
  /** Optional externally managed spaces; fetched automatically if omitted. */
  spaces?: SpaceDto[];
  /** Controlled or uncontrolled view state. */
  activeView?: WorkbenchView;
  onActiveViewChange?: (view: WorkbenchView) => void;
  /** Controlled or uncontrolled active space ID. */
  activeSpaceId?: string | null;
  onActiveSpaceChange?: (spaceId: string | null) => void;
  /** Controlled or uncontrolled selected node ID. */
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string, spaceId?: string) => void;
  /** Controlled or uncontrolled theme mode. */
  theme?: ThemeMode;
  onThemeChange?: (theme: ThemeMode) => void;
  /** Active editing state forwarded into realtime conflict detection. */
  editingContext?: EditingSessionContext;
  onReloadRemoteNode?: (nodeId: string) => void | Promise<void>;
  onCollabReset?: (
    nodeId: string,
    event: Extract<WsServerEvent, { type: "collab.sync.reset" }>,
  ) => void;
  /** Optional ref populated with a callback to report live editing activity for non-doc editors or title edits. */
  reportPresenceActivityRef?: React.MutableRefObject<
    ((nodeId: string, state: "viewing" | "editing") => void) | null
  >;
  /** Enable or disable WebSocket live sync & agent bridge. */
  realtimeEnabled?: boolean;
  agentBridgeEnabled?: boolean;
  /** Header title & optional right-hand actions slot. */
  headerTitle?: ReactNode;
  headerActions?: ReactNode;
  /** Optional custom sidebar replacement. */
  sidebar?: ReactNode;
  /** Workspace editor/main content slot when `activeView === "workspace"`. */
  children?: ReactNode;
  /** Callbacks for lifecycle events. */
  onSpaceLeft?: (spaceId: string) => void;
  onNodeCreated?: (node: NodeDetailDto) => void;
  onNodeDeleted?: (nodeId: string, spaceId: string) => void;
  onSignedOut?: () => void;
}

const MOBILE_DRAWER_QUERY = "(max-width: 899px)";
const MOBILE_SHELL_MEDIA = "@media (max-width: 899px)" as const;
const COMPACT_HEADER_MEDIA = "@media (max-width: 639px)" as const;

const styles = stylex.create({
  shell: {
    display: "grid",
    gridTemplateColumns: {
      default: "264px minmax(0, 1fr)",
      [MOBILE_SHELL_MEDIA]: "minmax(0, 1fr)",
    },
    height: "100%",
    width: "100%",
    backgroundColor: colors.bg,
    color: colors.text,
    fontFamily: font.sans,
    overflow: "hidden",
  },
  contentColumn: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    height: "100%",
    overflow: "hidden",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: {
      default: space.md,
      [COMPACT_HEADER_MEDIA]: space.xs,
    },
    minHeight: "calc(44px + env(safe-area-inset-top, 0px))",
    paddingTop: "env(safe-area-inset-top, 0px)",
    paddingBottom: 0,
    paddingLeft: {
      default: "max(14px, env(safe-area-inset-left, 0px))",
      [COMPACT_HEADER_MEDIA]: "max(14px, env(safe-area-inset-left, 0px))",
    },
    paddingRight: {
      default: "max(14px, env(safe-area-inset-right, 0px))",
      [COMPACT_HEADER_MEDIA]: "max(14px, env(safe-area-inset-right, 0px))",
    },
    borderBottomWidth: 0,
    borderBottomStyle: "none",
    backgroundColor: colors.bg,
    flexShrink: 0,
  },
  headerTitleGroup: {
    display: "flex",
    alignItems: "center",
    gap: {
      default: space.sm,
      [COMPACT_HEADER_MEDIA]: space.xs,
    },
    flex: "1 1 auto",
    minWidth: 0,
  },
  headerIcon: {
    display: {
      default: "inline-flex",
      [COMPACT_HEADER_MEDIA]: "none",
    },
    alignItems: "center",
    color: colors.textMuted,
    flexShrink: 0,
  },
  headerTitle: {
    margin: 0,
    flex: "1 1 auto",
    minWidth: 0,
    fontSize: font.sizeMd,
    fontWeight: 600,
    letterSpacing: "-0.01em",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  headerActionsWrap: {
    flexShrink: 0,
  },
  headerActionButton: {
    height: "28px",
    paddingInline: {
      default: space.sm,
      [COMPACT_HEADER_MEDIA]: "6px",
    },
    fontSize: font.sizeXs,
    color: colors.textMuted,
  },
  compactHiddenLabel: {
    display: {
      default: "inline",
      [COMPACT_HEADER_MEDIA]: "none",
    },
  },
  main: {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    scrollbarGutter: {
      default: "stable",
      [COMPACT_HEADER_MEDIA]: "auto",
    },
    paddingTop: {
      default: space.lg,
      [COMPACT_HEADER_MEDIA]: space.md,
    },
    paddingBottom: {
      default: "max(16px, env(safe-area-inset-bottom, 0px))",
      [COMPACT_HEADER_MEDIA]: "max(20px, env(safe-area-inset-bottom, 0px))",
    },
    paddingLeft: {
      default: "max(24px, env(safe-area-inset-left, 0px))",
      [COMPACT_HEADER_MEDIA]: "max(16px, env(safe-area-inset-left, 0px))",
    },
    paddingRight: {
      default: "max(24px, env(safe-area-inset-right, 0px))",
      [COMPACT_HEADER_MEDIA]: "max(16px, env(safe-area-inset-right, 0px))",
    },
    display: "flex",
    flexDirection: "column",
  },
});

const DEFAULT_TITLES: Record<NodeType, string> = {
  doc: "Untitled Page",
  excalidraw: "Untitled Whiteboard",
  html: "Untitled HTML Artifact",
  canvas: "Untitled Canvas",
  folder: "Untitled Folder",
};

export function WorkbenchLayout({
  spaces: providedSpaces,
  activeView: controlledView,
  onActiveViewChange,
  activeSpaceId: controlledSpaceId,
  onActiveSpaceChange,
  selectedNodeId: controlledNodeId,
  onSelectNode,
  theme: controlledTheme,
  onThemeChange,
  editingContext,
  onReloadRemoteNode,
  onCollabReset,
  reportPresenceActivityRef,
  realtimeEnabled = true,
  agentBridgeEnabled = true,
  headerTitle,
  headerActions,
  sidebar,
  children,
  onSpaceLeft,
  onNodeCreated,
  onNodeDeleted,
  onSignedOut,
}: WorkbenchLayoutProps) {
  const queryClient = useQueryClient();
  const shortcutHint = useShortcutHint("mod+k");
  const drawerId = useId();
  const drawerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const openBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const contentColumnRef = useRef<HTMLDivElement>(null);
  const openingRef = useRef(false);
  const openingTimerRef = useRef<number | null>(null);

  const [isMobileDrawer, setIsMobileDrawer] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(MOBILE_DRAWER_QUERY).matches;
  });
  const [drawerOpen, setDrawerOpen] = useState(false);

  const supportsNativePopover =
    typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia(MOBILE_DRAWER_QUERY);
    setIsMobileDrawer(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setIsMobileDrawer(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const clearOpeningGuard = useCallback(() => {
    openingRef.current = false;
    if (openingTimerRef.current !== null) {
      window.clearTimeout(openingTimerRef.current);
      openingTimerRef.current = null;
    }
  }, []);

  const resetDrawerDomState = useCallback(
    (restoreFocus: boolean) => {
      const drawer = drawerRef.current;
      const content = contentColumnRef.current;
      clearOpeningGuard();
      if (drawer) {
        if (supportsNativePopover) {
          try {
            if (drawer.matches(":popover-open")) {
              drawer.hidePopover();
            }
          } catch {
            // Element may no longer have popover attribute after switching to desktop mode.
          }
        } else {
          drawer.removeAttribute("data-fallback-open");
        }
        drawer.removeAttribute("aria-modal");
        drawer.style.removeProperty("--merak-drawer-backdrop");
      }
      if (content) {
        content.inert = false;
      }
      setDrawerOpen(false);
      if (restoreFocus) {
        openBtnRef.current?.focus();
      }
    },
    [clearOpeningGuard, supportsNativePopover],
  );

  // Clean up modal drawer state whenever the viewport widens back to desktop sidebar mode.
  useEffect(() => {
    if (!isMobileDrawer) {
      resetDrawerDomState(false);
    }
  }, [isMobileDrawer, resetDrawerDomState]);

  const openDrawer = useCallback(async () => {
    const drawer = drawerRef.current;
    const scroller = scrollerRef.current;
    const content = contentColumnRef.current;
    if (!isMobileDrawer || !drawer || !scroller) return;

    openingRef.current = true;
    if (openingTimerRef.current !== null) {
      window.clearTimeout(openingTimerRef.current);
    }
    openingTimerRef.current = window.setTimeout(() => {
      openingRef.current = false;
      openingTimerRef.current = null;
    }, 450);

    if (supportsNativePopover) {
      if (!drawer.matches(":popover-open")) {
        drawer.showPopover();
      }
    } else {
      drawer.setAttribute("data-fallback-open", "true");
    }

    if (content) {
      content.inert = true;
    }
    drawer.setAttribute("aria-modal", "true");
    setDrawerOpen(true);

    const supportsInitialTarget =
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("scroll-initial-target", "nearest");

    if (!supportsInitialTarget) {
      scroller.scrollTo({ left: scroller.offsetWidth, behavior: "instant" });
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }

    scroller.scrollTo({ left: 0, behavior: "auto" });

    if (!supportsNativePopover) {
      closeBtnRef.current?.focus({ preventScroll: true });
    }
  }, [isMobileDrawer, supportsNativePopover]);

  const closeDrawer = useCallback(() => {
    const drawer = drawerRef.current;
    const scroller = scrollerRef.current;
    if (!isMobileDrawer || !drawer || !scroller || !drawer.hasAttribute("aria-modal")) {
      return;
    }
    clearOpeningGuard();
    scroller.scrollTo({ left: scroller.offsetWidth, behavior: "auto" });
  }, [clearOpeningGuard, isMobileDrawer]);

  useEffect(() => {
    if (!isMobileDrawer) return;
    const drawer = drawerRef.current;
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    if (!drawer || !scroller || !sheet) return;

    const visibleThreshold = 1 / Math.max(window.innerWidth, 320);

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        if (entry.intersectionRatio === 1) {
          clearOpeningGuard();
          setDrawerOpen(true);
          return;
        }
        if (entry.intersectionRatio >= visibleThreshold) {
          openingRef.current = false;
          return;
        }
        if (openingRef.current) return;
        if (!drawer.hasAttribute("aria-modal")) return;
        resetDrawerDomState(true);
      },
      { root: drawer, threshold: [visibleThreshold, 1] },
    );
    observer.observe(sheet);

    const handleBackdropClick = (event: MouseEvent) => {
      if (!drawer.hasAttribute("aria-modal")) return;
      const target = event.target;
      if (target instanceof Node && drawer.contains(target) && !sheet.contains(target)) {
        closeDrawer();
      }
    };
    drawer.addEventListener("click", handleBackdropClick);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!drawer.hasAttribute("aria-modal")) return;
      if (document.querySelector('[data-slot="dialog-content"]:popover-open, dialog[open]')) {
        return;
      }
      closeDrawer();
    };
    document.addEventListener("keydown", handleKeyDown);

    const supportsScrollTimeline =
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("animation-timeline: scroll()");

    let removeScrollFallback: (() => void) | null = null;
    if (!supportsScrollTimeline) {
      const handleScroll = () => {
        const sheetWidth = sheet.offsetWidth;
        const ratio =
          sheetWidth > 0 ? Math.max(0, Math.min(1, 1 - scroller.scrollLeft / sheetWidth)) : 0;
        drawer.style.setProperty("--merak-drawer-backdrop", String(ratio));
      };
      scroller.addEventListener("scroll", handleScroll, { passive: true });
      removeScrollFallback = () => scroller.removeEventListener("scroll", handleScroll);
    }

    return () => {
      observer.disconnect();
      drawer.removeEventListener("click", handleBackdropClick);
      document.removeEventListener("keydown", handleKeyDown);
      removeScrollFallback?.();
      clearOpeningGuard();
    };
  }, [clearOpeningGuard, closeDrawer, isMobileDrawer, resetDrawerDomState]);

  const [uncontrolledView, setUncontrolledView] = useState<WorkbenchView>("workspace");
  const [uncontrolledSpaceId, setUncontrolledSpaceId] = useState<string | null>(null);
  const [uncontrolledNodeId, setUncontrolledNodeId] = useState<string | null>(null);
  const [uncontrolledTheme, setUncontrolledTheme] = useState<ThemeMode>("system");
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandInitialQuery, setCommandInitialQuery] = useState("");

  const activeView = controlledView ?? uncontrolledView;
  const theme = controlledTheme ?? uncontrolledTheme;

  const spacesQuery = useQuery({
    queryKey: workspaceQueryKeys.spaces(),
    queryFn: () => fetchSpaces(),
    enabled: providedSpaces === undefined,
  });

  const meQuery = useQuery({
    queryKey: workspaceQueryKeys.me(),
    queryFn: fetchCurrentActor,
  });
  const isAdmin = Boolean(meQuery.data?.isAdmin);

  const spaces = providedSpaces ?? spacesQuery.data ?? [];
  const activeSpaceId = controlledSpaceId ?? uncontrolledSpaceId ?? spaces[0]?.id ?? null;
  const selectedNodeId = controlledNodeId ?? uncontrolledNodeId;

  const setView = useCallback(
    (next: WorkbenchView) => {
      if (controlledView === undefined) {
        setUncontrolledView(next);
      }
      onActiveViewChange?.(next);
    },
    [controlledView, onActiveViewChange],
  );

  const setSpaceId = useCallback(
    (next: string | null) => {
      if (controlledSpaceId === undefined) {
        setUncontrolledSpaceId(next);
      }
      onActiveSpaceChange?.(next);
    },
    [controlledSpaceId, onActiveSpaceChange],
  );

  const selectNode = useCallback(
    (nodeId: string, spaceId?: string) => {
      setView("workspace");
      if (spaceId) {
        setSpaceId(spaceId);
      }
      if (controlledNodeId === undefined) {
        setUncontrolledNodeId(nodeId);
      }
      onSelectNode?.(nodeId, spaceId);
    },
    [controlledNodeId, onSelectNode, setSpaceId, setView],
  );

  const cycleTheme = useCallback(() => {
    const next: ThemeMode =
      theme === "system" ? "light" : theme === "light" ? "dark" : "system";
    if (controlledTheme === undefined) {
      setUncontrolledTheme(next);
    }
    onThemeChange?.(next);
  }, [controlledTheme, onThemeChange, theme]);

  const subscribedSpaceIds = useMemo(() => {
    const ids = new Set<string>();
    if (activeSpaceId) ids.add(activeSpaceId);
    for (const s of spaces) {
      ids.add(s.id);
    }
    return [...ids];
  }, [activeSpaceId, spaces]);

  const serverWsUrl = meQuery.data?.wsUrl ?? null;
  const resolvedWsUrl = resolveWsBaseUrl(API_ROUTES.ws, serverWsUrl);
  const needsWsTicket = Boolean(serverWsUrl || EXPLICIT_WS_URL || API_BASE_URL);
  const realtimeReady =
    Boolean(EXPLICIT_WS_URL || API_BASE_URL) || !meQuery.isPending;

  const realtime = useWorkspaceRealtime({
    spaceIds: subscribedSpaceIds,
    enabled: realtimeEnabled && subscribedSpaceIds.length > 0 && realtimeReady,
    url: resolvedWsUrl,
    resolveUrl: needsWsTicket
      ? async () => {
          const { ticket } = await createWsTicket();
          const target = new URL(resolvedWsUrl);
          target.searchParams.set("ticket", ticket);
          return target.toString();
        }
      : undefined,
    editingNodeId: editingContext?.editingNodeId ?? selectedNodeId,
    editingNodeType: editingContext?.editingNodeType ?? null,
    localVersion: editingContext?.localVersion ?? null,
    isDirty: editingContext?.isDirty ?? false,
    currentUserId: editingContext?.currentUserId ?? null,
    currentUserName: editingContext?.currentUserName ?? null,
    currentUserEmail: editingContext?.currentUserEmail ?? null,
    onReloadNode: onReloadRemoteNode,
    onCollabReset,
  });

  if (reportPresenceActivityRef) {
    reportPresenceActivityRef.current = realtime.reportPresenceActivity;
  }

  const activeCollabNodeId =
    activeView === "workspace" ? (editingContext?.editingNodeId ?? selectedNodeId) : null;
  const activeCollabNodeType = editingContext?.editingNodeType ?? null;
  const currentUserId = editingContext?.currentUserId ?? null;
  const currentUserName =
    editingContext?.currentUserName ?? meQuery.data?.name ?? null;
  const currentUserEmail =
    editingContext?.currentUserEmail ?? meQuery.data?.email ?? null;

  // Non-doc assets (HTML, Excalidraw, Canvas, Folder) still join the node room for live header presence & typing status.
  useEffect(() => {
    const client = realtime.wsClient;
    if (!client || !activeCollabNodeId || activeCollabNodeType === "doc") {
      return;
    }

    const color = currentUserId ? getCollabColorForUser(currentUserId) : undefined;
    const sendJoin = () => {
      client.sendMessage({
        type: "collab.join",
        nodeId: activeCollabNodeId,
        ...(color ? { color } : {}),
      });
    };

    if (client.getState() === "open") {
      sendJoin();
    }
    const unsubState = client.onStateChange((state) => {
      if (state === "open") {
        sendJoin();
      }
    });

    const handlePageHide = () => {
      client.sendMessage({ type: "collab.leave", nodeId: activeCollabNodeId });
    };
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      unsubState();
      window.removeEventListener("pagehide", handlePageHide);
      client.sendMessage({ type: "collab.leave", nodeId: activeCollabNodeId });
    };
  }, [
    realtime.wsClient,
    activeCollabNodeId,
    activeCollabNodeType,
    currentUserId,
  ]);

  const stableCurrentUser = useMemo(
    () =>
      currentUserId
        ? {
            id: currentUserId,
            name: currentUserName || currentUserEmail?.split("@")[0] || "Collaborator",
            email: currentUserEmail ?? undefined,
          }
        : null,
    [currentUserId, currentUserName, currentUserEmail],
  );

  const realtimeContextValue = useMemo(
    () => ({
      wsClient: realtime.wsClient,
      currentUser: stableCurrentUser,
      activeNodeId: activeCollabNodeId,
      reportPresenceActivity: realtime.reportPresenceActivity,
      requestNodeResync: (nodeId: string) => {
        if (onCollabReset) {
          onCollabReset(nodeId, {
            type: "collab.sync.reset",
            nodeId,
            spaceId: activeSpaceId ?? "",
            version: 1,
            collabGeneration: 1,
            actorId: currentUserId ?? "",
          });
          return;
        }
        void onReloadRemoteNode?.(nodeId);
      },
    }),
    [
      realtime.wsClient,
      stableCurrentUser,
      activeCollabNodeId,
      activeSpaceId,
      currentUserId,
      realtime.reportPresenceActivity,
      onCollabReset,
      onReloadRemoteNode,
    ],
  );

  const handleJumpToPeerCursor = useCallback((peer: CollabPeerPresence) => {
    if (peer.actorType === "agent") return;
    const escapedId =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(peer.userId)
        : peer.userId.replace(/"/g, '\\"');
    const cursorEl = document.querySelector<HTMLElement>(
      `[data-collab-user-id="${escapedId}"]`,
    );
    if (cursorEl) {
      cursorEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const createQuickNodeMutation = useMutation({
    mutationFn: createNode,
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.tree(created.spaceId),
      });
      onNodeCreated?.(created);
      selectNode(created.id, created.spaceId);
    },
  });

  useMerakAgentBridge(
    {
      getState: () => ({
        activeView,
        activeSpaceId,
        activeNodeId: selectedNodeId,
        theme,
        commandPaletteOpen: commandOpen,
        realtimeState: useRealtimeStore.getState().connectionState,
        hasConflict: useRealtimeStore.getState().conflictEvent !== null,
        spaces: spaces.map((s) => ({ id: s.id, name: s.name, visibility: s.visibility })),
      }),
      navigateNode: (nodeId, spaceId) => selectNode(nodeId, spaceId),
      switchSpace: (spaceId) => {
        setView("workspace");
        setSpaceId(spaceId);
      },
      openCommandPalette: (opts) => {
        if (opts?.query !== undefined) {
          setCommandInitialQuery(opts.query);
        }
        setCommandOpen(opts?.open ?? true);
      },
      openView: (view) => setView(view),
    },
    { enabled: agentBridgeEnabled },
  );

  const activeSpace = useMemo(
    () => spaces.find((s) => s.id === activeSpaceId) ?? null,
    [activeSpaceId, spaces],
  );

  const resolvedHeaderTitle =
    headerTitle ??
    (activeView === "gallery"
      ? "Media Gallery"
      : activeView === "mcp-tokens"
        ? "MCP Agent Tokens"
        : activeView === "admin"
          ? "Admin & Backups"
          : (activeSpace?.name ?? "Merak Workspace"));

  const handleSelectView = useCallback(
    (next: WorkbenchView) => {
      setView(next);
      closeDrawer();
    },
    [closeDrawer, setView],
  );

  const handleSelectNode = useCallback(
    (nodeId: string, spaceId?: string) => {
      selectNode(nodeId, spaceId);
      closeDrawer();
    },
    [closeDrawer, selectNode],
  );

  const handleOpenCommandPalette = useCallback(() => {
    closeDrawer();
    setCommandInitialQuery("");
    setCommandOpen(true);
  }, [closeDrawer]);

  const headerActionBtnProps = stylex.props(styles.headerActionButton);
  const headerActionBtnClassName = `${headerActionBtnProps.className ?? ""} merak-header-icon-hit`.trim();
  const mainProps = stylex.props(styles.main);
  const mainClassName = `${mainProps.className ?? ""} merak-workbench-main`.trim();

  const drawerAttrs = isMobileDrawer
    ? ({
        ...(supportsNativePopover ? { popover: "manual" } : { "data-popover-fallback": "true" }),
        role: "dialog",
        "aria-label": "Workspace navigation",
      } as Record<string, unknown>)
    : {};

  return (
    <ThemeScope theme={theme}>
      <div data-slot="merak-workbench-shell" {...stylex.props(styles.shell)}>
        <div
          ref={drawerRef}
          id={drawerId}
          className="merak-nav-drawer"
          data-mobile={isMobileDrawer ? "true" : "false"}
          {...drawerAttrs}
        >
          <div ref={scrollerRef} className="merak-nav-drawer-scroller">
            <div ref={sheetRef} className="merak-nav-drawer-sheet">
              {isMobileDrawer ? (
                <div className="merak-nav-drawer-bar">
                  <span className="merak-nav-drawer-brand">
                    <BrandLogo size="xs" decorative />
                    <span>Merak</span>
                  </span>
                  <button
                    ref={closeBtnRef}
                    type="button"
                    className="merak-nav-drawer-close"
                    aria-label="Close navigation"
                    autoFocus
                    onClick={closeDrawer}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              {sidebar ?? (
                <Sidebar
                  spaces={spaces}
                  activeView={activeView}
                  activeSpaceId={activeSpaceId}
                  selectedNodeId={selectedNodeId}
                  isAdmin={isAdmin}
                  onSelectView={handleSelectView}
                  onSelectSpace={(spaceId) => setSpaceId(spaceId)}
                  onSelectNode={handleSelectNode}
                  onOpenCommandPalette={handleOpenCommandPalette}
                  onSpaceLeft={onSpaceLeft}
                  onNodeCreated={onNodeCreated}
                  onNodeDeleted={(nodeId, spaceId) => {
                    if (selectedNodeId === nodeId && controlledNodeId === undefined) {
                      setUncontrolledNodeId(null);
                    }
                    onNodeDeleted?.(nodeId, spaceId);
                  }}
                  onSignedOut={onSignedOut}
                />
              )}
            </div>
          </div>
        </div>

        <div ref={contentColumnRef} {...stylex.props(styles.contentColumn)}>
          <header {...stylex.props(styles.header)}>
            <div {...stylex.props(styles.headerTitleGroup)}>
              <button
                ref={openBtnRef}
                type="button"
                className="merak-mobile-menu-btn"
                aria-label="Open navigation"
                aria-expanded={drawerOpen}
                aria-controls={drawerId}
                onClick={() => void openDrawer()}
              >
                <Menu size={18} aria-hidden="true" />
              </button>
              <span {...stylex.props(styles.headerIcon)} aria-hidden="true">
                <BrandLogo size="sm" decorative />
              </span>
              <h2 {...stylex.props(styles.headerTitle)}>{resolvedHeaderTitle}</h2>
            </div>

            <Inline gap="xs" xstyle={styles.headerActionsWrap}>
              {activeView === "workspace" && activeCollabNodeId ? (
                <RealtimePresenceSlot
                  currentUserId={currentUserId}
                  onSelectPeer={handleJumpToPeerCursor}
                />
              ) : null}

              {headerActions}

              <Button
                data-variant="ghost"
                aria-label="Open command palette"
                aria-keyshortcuts={shortcutHint.ariaKeyshortcuts}
                onClick={() => {
                  setCommandInitialQuery("");
                  setCommandOpen(true);
                }}
                {...headerActionBtnProps}
                className={headerActionBtnClassName}
              >
                <Search size={14} aria-hidden="true" />
                <span {...stylex.props(styles.compactHiddenLabel)}>{shortcutHint.text}</span>
              </Button>

              {realtimeEnabled ? (
                <RealtimeConnectionBadge
                  compactLabelClassName={stylex.props(styles.compactHiddenLabel).className}
                  compactLabelStyle={stylex.props(styles.compactHiddenLabel).style}
                />
              ) : null}

              <Button
                data-variant="ghost"
                aria-label={`Theme: ${theme}`}
                onClick={cycleTheme}
                {...headerActionBtnProps}
                className={headerActionBtnClassName}
              >
                <SunMoon size={14} aria-hidden="true" />
                <span {...stylex.props(styles.compactHiddenLabel)}>{theme}</span>
              </Button>
            </Inline>
          </header>

          <RealtimeConflictBannerSlot
            onReloadRemote={realtime.reloadRemote}
            onDismiss={realtime.dismissConflict}
          />

          <main {...mainProps} className={mainClassName}>
            <WorkspaceRealtimeContext.Provider value={realtimeContextValue}>
              {activeView === "gallery" ? (
                <MediaGalleryView
                  spaces={spaces}
                  defaultSpaceId={activeSpaceId}
                  onOpenNode={(nodeId) => selectNode(nodeId)}
                />
              ) : activeView === "mcp-tokens" ? (
                <McpTokensPanel spaces={spaces} />
              ) : activeView === "admin" ? (
                <AdminAccessPanel />
              ) : (
                children
              )}
            </WorkspaceRealtimeContext.Provider>
          </main>
        </div>
      </div>

      <CommandPalette
        open={commandOpen}
        onOpenChange={(nextOpen) => {
          setCommandOpen(nextOpen);
          if (!nextOpen) setCommandInitialQuery("");
        }}
        spaces={spaces}
        activeSpaceId={activeSpaceId}
        initialQuery={commandInitialQuery}
        onSelectNode={(nodeId, spaceId) => selectNode(nodeId, spaceId)}
        onOpenGallery={() => setView("gallery")}
        onOpenMcpTokens={() => setView("mcp-tokens")}
        onCreateNode={(type, spaceId) => {
          createQuickNodeMutation.mutate({
            spaceId,
            parentId: null,
            type,
            title: DEFAULT_TITLES[type],
          });
        }}
        onCycleTheme={cycleTheme}
      />

      <ToastRegion />
    </ThemeScope>
  );
}

export { WorkbenchLayout as WorkbenchShell };

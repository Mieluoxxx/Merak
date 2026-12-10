import type {
  NodeAppearance,
  NodeDetailDto,
  NodeProperties,
  NodePropertiesPatch,
  NodeType,
  SpaceDto,
} from "@merak/shared";
import {
  Badge,
  Button,
  EmptyState,
  Inline,
  Input,
  ThemeScope,
  toast,
  type ThemeMode,
} from "@merak/ui";
import { colors, font, radius, space } from "@merak/ui/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Blocks, Clock, Eye, FileText, Folder, Lock, Network, PenTool, Users } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { BrandLogo } from "./components/BrandLogo.js";
import { AssetEditorRouter } from "./editors/AssetEditorRouter.js";
import { NodeHistoryDrawer } from "./editors/NodeHistoryDrawer.js";
import { NodeMenuPopover } from "./editors/NodeMenuPopover.js";
import { NodeUpdatesPanel } from "./editors/NodeUpdatesPanel.js";
import { type WorkbenchView } from "./features/agent/bridge.js";
import {
  createNodeSaveQueue,
  type NodePatchPayload,
  type NodeSaveQueue,
} from "./features/api/autoSaveQueue.js";
import {
  createNode,
  fetchNode,
  fetchSpaces,
  redeemInviteCode,
  updateNode,
  updateSpace,
  uploadMediaFile,
  workspaceQueryKeys,
} from "./features/api/workspace-api.js";
import { AuthScreen } from "./features/auth/index.js";
import { SpaceShareDialog } from "./features/spaces/SpaceShareDialog.js";
import { WorkbenchLayout } from "./layout/WorkbenchLayout.js";
import { useSession } from "./lib/auth-client.js";

type SaveStatus = "idle" | "saving" | "saved" | "error";

const DEFAULT_TITLES: Record<NodeType, string> = {
  doc: "Untitled Page",
  excalidraw: "Untitled Whiteboard",
  html: "Untitled HTML Artifact",
  canvas: "Untitled Canvas",
  folder: "Untitled Folder",
};

const COMPACT_HEADER_MEDIA = "@media (max-width: 639px)" as const;

const styles = stylex.create({
  loadingScreen: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    height: "100%",
    width: "100%",
    backgroundColor: colors.bg,
    color: colors.textMuted,
    fontFamily: font.sans,
    fontSize: font.sizeSm,
  },
  titleInput: {
    width: "100%",
    minWidth: 0,
    maxWidth: "360px",
    height: "28px",
    paddingInline: space.sm,
    borderRadius: radius.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.bgHover,
      ":focus": colors.bgElevated,
    },
    borderColor: "transparent",
    fontSize: font.sizeMd,
    fontWeight: 600,
    color: colors.text,
  },
  emptyActions: {
    flexDirection: {
      default: "row",
      [COMPACT_HEADER_MEDIA]: "column",
    },
    alignItems: {
      default: "center",
      [COMPACT_HEADER_MEDIA]: "stretch",
    },
    width: {
      default: "auto",
      [COMPACT_HEADER_MEDIA]: "100%",
    },
    maxWidth: {
      default: "none",
      [COMPACT_HEADER_MEDIA]: "260px",
    },
  },
  emptyActionBtn: {
    height: {
      default: "34px",
      [COMPACT_HEADER_MEDIA]: "42px",
    },
    width: {
      default: "auto",
      [COMPACT_HEADER_MEDIA]: "100%",
    },
    justifyContent: "center",
    paddingInline: "14px",
    borderRadius: radius.md,
    fontSize: font.sizeSm,
  },
  editorContainer: {
    flex: "1 1 auto",
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  saveStatusText: {
    display: {
      default: "inline",
      [COMPACT_HEADER_MEDIA]: "none",
    },
    fontSize: font.sizeXs,
    fontWeight: 500,
    color: colors.textMuted,
    userSelect: "none",
  },
  saveStatusError: {
    fontSize: font.sizeXs,
    fontWeight: 500,
    color: colors.danger,
    userSelect: "none",
  },
});

function useResolvedTheme(themeMode: ThemeMode): "light" | "dark" {
  const [systemDark, setSystemDark] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const handler = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  if (themeMode === "light") return "light";
  if (themeMode === "dark") return "dark";
  return systemDark ? "dark" : "light";
}

export function App() {
  const queryClient = useQueryClient();
  const session = useSession();

  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const resolvedTheme = useResolvedTheme(themeMode);

  const [activeView, setActiveView] = useState<WorkbenchView>("workspace");
  const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const [draft, setDraft] = useState<{ nodeId: string; content: string; title: string } | null>(
    null,
  );
  const [spaceNameDraft, setSpaceNameDraft] = useState<{ spaceId: string; name: string } | null>(
    null,
  );
  const [isDirty, setIsDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [editorHeaderSlot, setEditorHeaderSlot] = useState<HTMLDivElement | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyInitialVersion, setHistoryInitialVersion] = useState<number | null>(null);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [headerShareOpen, setHeaderShareOpen] = useState(false);
  const [collabResetNonce, setCollabResetNonce] = useState(0);

  const contentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportPresenceActivityRef = useRef<
    ((nodeId: string, state: "viewing" | "editing") => void) | null
  >(null);
  const lastActivityPingRef = useRef(0);
  const redeemedInviteRef = useRef<string | null>(null);
  const stagedPatchRef = useRef<Map<string, NodePatchPayload>>(new Map());
  const activeNodeRef = useRef<NodeDetailDto | null>(null);
  const activeSpaceRef = useRef<SpaceDto | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const spaceNameDraftRef = useRef(spaceNameDraft);
  spaceNameDraftRef.current = spaceNameDraft;

  const isAuthenticated = Boolean(session.data?.user);

  const spacesQuery = useQuery({
    queryKey: workspaceQueryKeys.spaces(),
    queryFn: () => fetchSpaces(),
    enabled: isAuthenticated,
  });

  const spaces = spacesQuery.data ?? [];
  const effectiveSpaceId = useMemo(() => {
    if (activeSpaceId && spaces.some((s) => s.id === activeSpaceId)) {
      return activeSpaceId;
    }
    return spaces[0]?.id ?? null;
  }, [activeSpaceId, spaces]);

  const activeSpace = useMemo(
    () => (effectiveSpaceId ? spaces.find((s) => s.id === effectiveSpaceId) ?? null : null),
    [effectiveSpaceId, spaces],
  );
  activeSpaceRef.current = activeSpace;

  const effectiveSpaceNameDraft =
    activeSpace && spaceNameDraft?.spaceId === activeSpace.id
      ? spaceNameDraft.name
      : (activeSpace?.name ?? "");

  useEffect(() => {
    setSpaceNameDraft((prev) =>
      prev && prev.spaceId === activeSpace?.id ? null : prev,
    );
  }, [activeSpace?.id, activeSpace?.name]);

  const renameActiveSpaceMutation = useMutation({
    mutationFn: ({ spaceId, name }: { spaceId: string; name: string }) =>
      updateSpace(spaceId, { name }),
    onSuccess: async (updated) => {
      queryClient.setQueryData<SpaceDto[]>(workspaceQueryKeys.spaces(), (prev) =>
        prev ? prev.map((item) => (item.id === updated.id ? updated : item)) : prev,
      );
      setSpaceNameDraft((prev) => (prev?.spaceId === updated.id ? null : prev));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.spaces() }),
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.spaceInvites(updated.id) }),
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.adminInviteCodes() }),
      ]);
      toast.success(`Renamed project to "${updated.name}"`);
    },
    onError: (err, variables) => {
      setSpaceNameDraft((prev) => (prev?.spaceId === variables.spaceId ? null : prev));
      toast.error(err instanceof Error ? err.message : "Failed to rename project");
    },
  });

  const handleSpaceNameChange = useCallback((nextName: string) => {
    const target = activeSpaceRef.current;
    if (!target || target.myRole !== "owner") return;
    setSpaceNameDraft({ spaceId: target.id, name: nextName });
  }, []);

  const handleSpaceNameCommit = useCallback(() => {
    const target = activeSpaceRef.current;
    if (!target || target.myRole !== "owner" || renameActiveSpaceMutation.isPending) return;
    const currentDraft =
      spaceNameDraftRef.current?.spaceId === target.id
        ? spaceNameDraftRef.current.name
        : target.name;
    const trimmed = currentDraft.trim();
    if (!trimmed || trimmed === target.name) {
      setSpaceNameDraft(null);
      return;
    }
    if (trimmed.length > 120) {
      toast.error("Project name must be 120 characters or fewer");
      setSpaceNameDraft(null);
      return;
    }
    setSpaceNameDraft({ spaceId: target.id, name: trimmed });
    renameActiveSpaceMutation.mutate({ spaceId: target.id, name: trimmed });
  }, [renameActiveSpaceMutation]);

  const handleSpaceNameKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      event.preventDefault();
      spaceNameDraftRef.current = null;
      setSpaceNameDraft(null);
      event.currentTarget.blur();
    }
  }, []);

  // If a signed-in user opens a project invite link (?invite=MRK-XXXX-XXXX), redeem it directly.
  useEffect(() => {
    if (!isAuthenticated || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("invite")?.trim();
    if (!code || redeemedInviteRef.current === code) return;
    redeemedInviteRef.current = code;

    const clearUrlInvite = () => {
      const url = new URL(window.location.href);
      if (url.searchParams.has("invite")) {
        url.searchParams.delete("invite");
        window.history.replaceState({}, "", url.toString());
      }
    };

    void redeemInviteCode(code)
      .then(async (result) => {
        clearUrlInvite();
        await queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.spaces() });
        setActiveView("workspace");
        setActiveSpaceId(result.spaceId);
        setSelectedNodeId(null);
        toast.success(
          result.alreadyMember
            ? `Opened "${result.spaceName}"`
            : `Joined "${result.spaceName}" as ${result.role}`,
        );
      })
      .catch((err) => {
        clearUrlInvite();
        toast.error(err instanceof Error ? err.message : "Failed to redeem invite link");
      });
  }, [isAuthenticated, queryClient]);

  const nodeQuery = useQuery({
    queryKey: workspaceQueryKeys.node(selectedNodeId ?? "__none__"),
    queryFn: () => fetchNode(selectedNodeId!),
    enabled: isAuthenticated && Boolean(selectedNodeId),
  });

  const activeNode = selectedNodeId ? (nodeQuery.data ?? null) : null;
  activeNodeRef.current = activeNode;

  const effectiveDraftContent =
    activeNode && draft?.nodeId === activeNode.id ? draft.content : (activeNode?.content ?? "");
  const effectiveDraftTitle =
    activeNode && draft?.nodeId === activeNode.id ? draft.title : (activeNode?.title ?? "");

  const saveQueue = useMemo<NodeSaveQueue>(
    () =>
      createNodeSaveQueue({
        getExpectedVersion: (nodeId) => {
          const cachedVersion = queryClient.getQueryData<NodeDetailDto>(
            workspaceQueryKeys.node(nodeId),
          )?.version;
          const refVersion =
            activeNodeRef.current?.id === nodeId ? activeNodeRef.current.version : undefined;
          if (cachedVersion !== undefined && refVersion !== undefined) {
            return Math.max(cachedVersion, refVersion);
          }
          return cachedVersion ?? refVersion;
        },
        sendPatch: (nodeId, payload, options) => {
          void queryClient.cancelQueries({ queryKey: workspaceQueryKeys.node(nodeId) });
          return updateNode(nodeId, payload, options);
        },
        onSaved: (nodeId, updated, sent) => {
          queryClient.setQueryData(workspaceQueryKeys.node(nodeId), updated);
          if (activeNodeRef.current?.id === nodeId) {
            activeNodeRef.current = updated;
          }
          if (sent.title !== undefined) {
            void queryClient.invalidateQueries({
              queryKey: workspaceQueryKeys.tree(updated.spaceId),
            });
          }
        },
        onError: (nodeId, err, sent) => {
          // Stale CRDT projections (409) are expected during external resets; refresh silently instead of alarming the user.
          if (sent.collabSync && err instanceof Error && /stale|conflict|locked/i.test(err.message)) {
            if (activeNodeRef.current?.id === nodeId) {
              setSaveStatus("idle");
            }
            return;
          }
          if (activeNodeRef.current?.id === nodeId) {
            setSaveStatus("error");
          }
          toast.error(err instanceof Error ? err.message : "Failed to save changes");
        },
        onStateChange: (nodeId, state) => {
          if (activeNodeRef.current?.id !== nodeId) return;
          if (state.inFlight || state.hasQueued) {
            setSaveStatus("saving");
            return;
          }
          if (!stagedPatchRef.current.has(nodeId)) {
            if (state.lastOutcome === "error") {
              setSaveStatus("error");
            } else if (state.lastOutcome === "saved") {
              setIsDirty(false);
              setSaveStatus("saved");
            }
          }
        },
      }),
    [queryClient],
  );

  // Sync draft state when switching nodes or when a background reload updates a clean node.
  useEffect(() => {
    setHistoryOpen(false);
    if (contentTimerRef.current) {
      clearTimeout(contentTimerRef.current);
      contentTimerRef.current = null;
    }
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    if (!activeNode) {
      setDraft(null);
      setIsDirty(false);
      setSaveStatus("idle");
      return;
    }
    setDraft({ nodeId: activeNode.id, content: activeNode.content, title: activeNode.title });
    const hasPending = stagedPatchRef.current.has(activeNode.id) || saveQueue.isBusy(activeNode.id);
    setIsDirty(hasPending);
    setSaveStatus(saveQueue.isBusy(activeNode.id) ? "saving" : "idle");
  }, [activeNode?.id, saveQueue]);

  useEffect(() => {
    if (!activeNode) return;
    const staged = stagedPatchRef.current.get(activeNode.id);
    if (!isDirty && !saveQueue.isBusy(activeNode.id) && !staged) {
      setDraft({ nodeId: activeNode.id, content: activeNode.content, title: activeNode.title });
      return;
    }
    // Keep remote title renames visible even while a collaborative Markdown content projection is queued.
    if (activeNode.type === "doc" && !staged?.title) {
      setDraft((prev) =>
        prev && prev.nodeId === activeNode.id && prev.title !== activeNode.title
          ? { ...prev, title: activeNode.title }
          : prev,
      );
    }
  }, [activeNode?.version, activeNode?.content, activeNode?.title, activeNode?.type, isDirty, saveQueue]);

  const flushPendingSave = useCallback(
    (options?: { keepalive?: boolean }) => {
      if (contentTimerRef.current) {
        clearTimeout(contentTimerRef.current);
        contentTimerRef.current = null;
      }
      if (titleTimerRef.current) {
        clearTimeout(titleTimerRef.current);
        titleTimerRef.current = null;
      }
      if (stagedPatchRef.current.size > 0) {
        const entries = Array.from(stagedPatchRef.current.entries());
        stagedPatchRef.current.clear();
        for (const [nodeId, patch] of entries) {
          void saveQueue.enqueue(nodeId, patch, options);
        }
      }
      if (options?.keepalive) {
        void saveQueue.flush(undefined, { keepalive: true });
      }
    },
    [saveQueue],
  );

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushPendingSave({ keepalive: true });
      }
    };
    const handlePageHide = () => {
      flushPendingSave({ keepalive: true });
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      flushPendingSave();
    };
  }, [flushPendingSave]);

  const pingEditingPresence = useCallback((nodeId: string) => {
    const now = Date.now();
    if (now - lastActivityPingRef.current < 1200) return;
    lastActivityPingRef.current = now;
    reportPresenceActivityRef.current?.(nodeId, "editing");
  }, []);

  const handleCollabReset = useCallback(
    async (nodeId: string) => {
      // Only Markdown documents use CRDT state; preserve unsaved drafts in HTML/Canvas/Excalidraw editors.
      if (activeNodeRef.current?.id !== nodeId || activeNodeRef.current.type !== "doc") {
        return;
      }
      if (contentTimerRef.current) {
        clearTimeout(contentTimerRef.current);
        contentTimerRef.current = null;
      }
      // Preserve any pending title edit while clearing only the superseded collaborative body patch.
      const staged = stagedPatchRef.current.get(nodeId);
      if (staged?.title !== undefined) {
        stagedPatchRef.current.set(nodeId, { title: staged.title });
      } else {
        stagedPatchRef.current.delete(nodeId);
        setIsDirty(false);
      }
      await queryClient.refetchQueries({ queryKey: workspaceQueryKeys.node(nodeId) });
      setCollabResetNonce((n) => n + 1);
    },
    [queryClient],
  );

  const handleCollabProject = useCallback(
    (nextContent: string, meta: { collabGeneration: number; collabSeq: number }) => {
      const target = activeNodeRef.current;
      if (!target || target.isLocked || target.type !== "doc") return;
      const nodeId = target.id;
      pingEditingPresence(nodeId);

      setDraft((prev) => ({
        nodeId,
        content: nextContent,
        title: prev?.nodeId === nodeId ? prev.title : target.title,
      }));
      setIsDirty(true);
      setSaveStatus("idle");

      const prevStaged = stagedPatchRef.current.get(nodeId) ?? {};
      const nextGen = meta.collabGeneration;
      const prevGen = prevStaged.collabGeneration ?? 0;
      if (nextGen < prevGen) return;
      if (nextGen === prevGen && meta.collabSeq < (prevStaged.collabSeq ?? 0)) return;

      stagedPatchRef.current.set(nodeId, {
        ...prevStaged,
        content: nextContent,
        collabSync: true,
        collabGeneration: nextGen,
        collabSeq: meta.collabSeq,
      });

      if (contentTimerRef.current) {
        clearTimeout(contentTimerRef.current);
      }
      contentTimerRef.current = setTimeout(() => {
        contentTimerRef.current = null;
        const staged = stagedPatchRef.current.get(nodeId);
        if (staged) {
          const { content, collabSync, collabGeneration, collabSeq, ...rest } = staged;
          if (rest.title !== undefined) {
            stagedPatchRef.current.set(nodeId, rest);
          } else {
            stagedPatchRef.current.delete(nodeId);
          }
          if (content !== undefined) {
            void saveQueue.enqueue(nodeId, {
              content,
              collabSync: collabSync ?? true,
              collabGeneration,
              collabSeq,
            });
          }
        }
      }, 1000);
    },
    [pingEditingPresence, saveQueue],
  );

  const handleContentChange = useCallback(
    (nextContent: string) => {
      const target = activeNodeRef.current;
      if (!target || target.isLocked) return;
      const nodeId = target.id;
      pingEditingPresence(nodeId);

      setDraft((prev) => ({
        nodeId,
        content: nextContent,
        title: prev?.nodeId === nodeId ? prev.title : target.title,
      }));
      setIsDirty(true);
      setSaveStatus("idle");

      const prevStaged = stagedPatchRef.current.get(nodeId) ?? {};
      stagedPatchRef.current.set(nodeId, { ...prevStaged, content: nextContent });

      if (contentTimerRef.current) {
        clearTimeout(contentTimerRef.current);
      }
      contentTimerRef.current = setTimeout(() => {
        contentTimerRef.current = null;
        const staged = stagedPatchRef.current.get(nodeId);
        if (staged) {
          const { content, collabSync, collabGeneration, collabSeq, ...rest } = staged;
          if (rest.title !== undefined) {
            stagedPatchRef.current.set(nodeId, rest);
          } else {
            stagedPatchRef.current.delete(nodeId);
          }
          if (content !== undefined) {
            void saveQueue.enqueue(nodeId, {
              content,
              ...(collabSync ? { collabSync, collabGeneration, collabSeq } : {}),
            });
          }
        }
      }, 600);
    },
    [pingEditingPresence, saveQueue],
  );

  const handleImmediateSave = useCallback(
    async (
      nextContent: string,
      meta?: { collabGeneration?: number; collabSeq?: number },
    ) => {
      const target = activeNodeRef.current;
      if (!target || target.isLocked) return;
      const nodeId = target.id;
      if (contentTimerRef.current) {
        clearTimeout(contentTimerRef.current);
        contentTimerRef.current = null;
      }
      const staged = stagedPatchRef.current.get(nodeId);
      if (staged) {
        const {
          content: _drop,
          collabSync: _dropCollab,
          collabGeneration: _dropGen,
          collabSeq: _dropSeq,
          ...rest
        } = staged;
        if (rest.title !== undefined) {
          stagedPatchRef.current.set(nodeId, rest);
        } else {
          stagedPatchRef.current.delete(nodeId);
        }
      }
      setDraft((prev) => ({
        nodeId,
        content: nextContent,
        title: prev?.nodeId === nodeId ? prev.title : target.title,
      }));
      setSaveStatus("saving");
      await saveQueue.enqueue(nodeId, {
        content: nextContent,
        ...(target.type === "doc" && meta?.collabGeneration !== undefined
          ? {
              collabSync: true,
              collabGeneration: meta.collabGeneration,
              collabSeq: meta.collabSeq,
            }
          : {}),
      });
    },
    [saveQueue],
  );

  const handleTitleChange = useCallback(
    (nextTitle: string) => {
      const target = activeNodeRef.current;
      if (!target || target.isLocked) return;
      const nodeId = target.id;
      pingEditingPresence(nodeId);

      setDraft((prev) => ({
        nodeId,
        content: prev?.nodeId === nodeId ? prev.content : target.content,
        title: nextTitle,
      }));

      if (titleTimerRef.current) {
        clearTimeout(titleTimerRef.current);
        titleTimerRef.current = null;
      }

      const trimmed = nextTitle.trim();
      const prevStaged = stagedPatchRef.current.get(nodeId);
      if (!trimmed || trimmed === target.title) {
        if (prevStaged) {
          const { title: _drop, ...rest } = prevStaged;
          if (rest.content !== undefined) {
            stagedPatchRef.current.set(nodeId, rest);
          } else {
            stagedPatchRef.current.delete(nodeId);
          }
        }
        if (!stagedPatchRef.current.has(nodeId) && !saveQueue.isBusy(nodeId)) {
          const currentDraftContent =
            draftRef.current?.nodeId === nodeId ? draftRef.current.content : target.content;
          if (currentDraftContent === target.content) {
            setIsDirty(false);
          }
        }
        return;
      }

      setIsDirty(true);
      setSaveStatus("idle");
      stagedPatchRef.current.set(nodeId, { ...prevStaged, title: trimmed });

      titleTimerRef.current = setTimeout(() => {
        titleTimerRef.current = null;
        const staged = stagedPatchRef.current.get(nodeId);
        if (staged) {
          const { title, ...rest } = staged;
          if (rest.content !== undefined) {
            stagedPatchRef.current.set(nodeId, rest);
          } else {
            stagedPatchRef.current.delete(nodeId);
          }
          if (title !== undefined) {
            void saveQueue.enqueue(nodeId, { title });
          }
        }
      }, 600);
    },
    [saveQueue],
  );

  const handleTitleCommit = useCallback(async () => {
    if (titleTimerRef.current) {
      clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    const target = activeNodeRef.current;
    if (!target || target.isLocked) return;
    const nodeId = target.id;
    const currentDraftTitle =
      draftRef.current?.nodeId === nodeId ? draftRef.current.title : target.title;
    const trimmed = currentDraftTitle.trim();

    const staged = stagedPatchRef.current.get(nodeId);
    if (staged) {
      const { title: _drop, ...rest } = staged;
      if (rest.content !== undefined) {
        stagedPatchRef.current.set(nodeId, rest);
      } else {
        stagedPatchRef.current.delete(nodeId);
      }
    }

    if (!trimmed) {
      setDraft((prev) =>
        prev?.nodeId === nodeId ? { ...prev, title: target.title } : prev,
      );
      return;
    }
    if (trimmed === target.title) return;
    setSaveStatus("saving");
    await saveQueue.enqueue(nodeId, { title: trimmed });
  }, [saveQueue]);

  const handleTitleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          return;
        }
        event.preventDefault();
        event.currentTarget.blur();
      } else if (event.key === "Escape" && activeNodeRef.current) {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          return;
        }
        const target = activeNodeRef.current;
        if (titleTimerRef.current) {
          clearTimeout(titleTimerRef.current);
          titleTimerRef.current = null;
        }
        const staged = stagedPatchRef.current.get(target.id);
        if (staged) {
          const { title: _drop, ...rest } = staged;
          if (rest.content !== undefined) {
            stagedPatchRef.current.set(target.id, rest);
          } else {
            stagedPatchRef.current.delete(target.id);
          }
        }
        setDraft((prev) =>
          prev?.nodeId === target.id ? { ...prev, title: target.title } : prev,
        );
        event.currentTarget.blur();
      }
    },
    [],
  );

  const handleCreateChild = useCallback(
    async (input: { type: NodeType; title: string; content?: string }) => {
      const target = activeNodeRef.current;
      if (!target) {
        throw new Error("No active parent node");
      }
      const created = await createNode({
        spaceId: target.spaceId,
        parentId: target.id,
        type: input.type,
        title: input.title,
        content: input.content,
      });
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.tree(created.spaceId),
      });
      return created;
    },
    [queryClient],
  );

  const quickCreateMutation = useMutation({
    mutationFn: createNode,
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.tree(created.spaceId),
      });
      setActiveView("workspace");
      setActiveSpaceId(created.spaceId);
      setSelectedNodeId(created.id);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to create asset");
    },
  });

  const handleUpdateMeta = useCallback(
    async (patch: {
      isLocked?: boolean;
      appearance?: Partial<NodeAppearance>;
      properties?: NodeProperties;
      propertiesPatch?: NodePropertiesPatch;
    }) => {
      const target = activeNodeRef.current;
      if (!target) return;
      try {
        if (patch.isLocked === true || patch.properties !== undefined) {
          flushPendingSave();
          await saveQueue.flush(target.id);
        }
        const latest = activeNodeRef.current ?? target;
        const updated = await updateNode(latest.id, {
          ...patch,
          ...(patch.properties !== undefined ? { expectedVersion: latest.version } : {}),
        });
        queryClient.setQueryData(workspaceQueryKeys.node(updated.id), updated);
        if (activeNodeRef.current?.id === updated.id) {
          activeNodeRef.current = updated;
        }
        if (patch.isLocked !== undefined) {
          void queryClient.invalidateQueries({
            queryKey: workspaceQueryKeys.tree(updated.spaceId),
          });
          toast.success(updated.isLocked ? "Page locked" : "Page unlocked");
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to update page metadata");
      }
    },
    [flushPendingSave, queryClient, saveQueue],
  );

  const handleRevisionRestored = useCallback(
    (updated: NodeDetailDto) => {
      if (contentTimerRef.current) {
        clearTimeout(contentTimerRef.current);
        contentTimerRef.current = null;
      }
      if (titleTimerRef.current) {
        clearTimeout(titleTimerRef.current);
        titleTimerRef.current = null;
      }
      stagedPatchRef.current.delete(updated.id);
      queryClient.setQueryData(workspaceQueryKeys.node(updated.id), updated);
      activeNodeRef.current = updated;
      setDraft({ nodeId: updated.id, content: updated.content, title: updated.title });
      setIsDirty(false);
      setSaveStatus("saved");
      void queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.tree(updated.spaceId),
      });
    },
    [queryClient],
  );

  const handleReloadRemoteNode = useCallback(
    async (nodeId: string) => {
      if (contentTimerRef.current) {
        clearTimeout(contentTimerRef.current);
        contentTimerRef.current = null;
      }
      if (titleTimerRef.current) {
        clearTimeout(titleTimerRef.current);
        titleTimerRef.current = null;
      }
      stagedPatchRef.current.delete(nodeId);
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.node(nodeId),
      });
      const fresh = await fetchNode(nodeId);
      queryClient.setQueryData(workspaceQueryKeys.node(nodeId), fresh);
      setDraft({ nodeId: fresh.id, content: fresh.content, title: fresh.title });
      setIsDirty(false);
      setSaveStatus("saved");
    },
    [queryClient],
  );

  const handleSignedOut = useCallback(() => {
    setSelectedNodeId(null);
    setActiveSpaceId(null);
    queryClient.clear();
    void session.refetch();
  }, [queryClient, session]);

  const handleSpaceLeft = useCallback(
    (leftSpaceId: string) => {
      if (activeSpaceId === leftSpaceId || activeNode?.spaceId === leftSpaceId) {
        setSelectedNodeId(null);
        setActiveSpaceId(null);
      }
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.spaces() });
    },
    [activeNode?.spaceId, activeSpaceId, queryClient],
  );

  const selectNodeAndFlush = useCallback(
    (nodeId: string, spaceId?: string) => {
      if (nodeId !== selectedNodeId) {
        flushPendingSave();
      }
      if (spaceId) setActiveSpaceId(spaceId);
      setSelectedNodeId(nodeId);
    },
    [flushPendingSave, selectedNodeId],
  );

  const handleCollabResetStable = useCallback(
    (nodeId: string) => {
      void handleCollabReset(nodeId);
    },
    [handleCollabReset],
  );

  const handleEditActivityStable = useCallback(() => {
    if (activeNode?.id) {
      pingEditingPresence(activeNode.id);
    }
  }, [activeNode?.id, pingEditingPresence]);

  const handleUploadMediaStable = useCallback(
    (file: File) => uploadMediaFile(file, { spaceId: activeNode?.spaceId }),
    [activeNode?.spaceId],
  );

  const handleOpenNodeStable = useCallback(
    (nodeId: string) => {
      selectNodeAndFlush(nodeId);
    },
    [selectNodeAndFlush],
  );

  const resolveNodeStable = useCallback(
    (nodeId: string) =>
      queryClient
        .fetchQuery({
          queryKey: workspaceQueryKeys.node(nodeId),
          queryFn: () => fetchNode(nodeId),
          staleTime: 30_000,
        })
        .catch(() => null),
    [queryClient],
  );

  const editingContextValue = useMemo(
    () => ({
      editingNodeId: activeNode?.id ?? null,
      editingNodeType: activeNode?.type ?? null,
      localVersion: activeNode?.version ?? null,
      isDirty,
      currentUserId: session.data?.user.id ?? null,
      currentUserName: session.data?.user.name ?? null,
      currentUserEmail: session.data?.user.email ?? null,
    }),
    [
      activeNode?.id,
      activeNode?.type,
      activeNode?.version,
      isDirty,
      session.data?.user.id,
      session.data?.user.name,
      session.data?.user.email,
    ],
  );

  const editorNodeValue = useMemo(
    () =>
      activeNode
        ? {
            ...activeNode,
            title: effectiveDraftTitle,
            content: effectiveDraftContent,
          }
        : null,
    [activeNode, effectiveDraftTitle, effectiveDraftContent],
  );

  if (session.isPending) {
    return (
      <ThemeScope theme={themeMode}>
        <div {...stylex.props(styles.loadingScreen)}>Loading Merak workspace...</div>
      </ThemeScope>
    );
  }

  if (!session.data) {
    return (
      <ThemeScope theme={themeMode}>
        <AuthScreen onAuthenticated={() => void session.refetch()} />
      </ThemeScope>
    );
  }

  const activeNodeSpace = activeNode
    ? spaces.find((s) => s.id === activeNode.spaceId) ?? activeSpace
    : activeSpace;
  const isViewerRole = activeNodeSpace?.myRole === "viewer";
  const isNodeLocked = Boolean(activeNode?.isLocked);
  const isReadOnly = isNodeLocked || isViewerRole;

  const headerTitle =
    activeView === "workspace" && activeNode ? (
      <Input
        aria-label="Document title"
        readOnly={isReadOnly}
        value={effectiveDraftTitle}
        onValueChange={handleTitleChange}
        onBlur={() => void handleTitleCommit()}
        onKeyDown={handleTitleKeyDown}
        {...stylex.props(styles.titleInput)}
      />
    ) : activeView === "workspace" && activeSpace && activeSpace.myRole === "owner" ? (
      <Input
        aria-label="Project name"
        maxLength={120}
        enterKeyHint="done"
        value={effectiveSpaceNameDraft}
        disabled={renameActiveSpaceMutation.isPending}
        onValueChange={handleSpaceNameChange}
        onBlur={handleSpaceNameCommit}
        onKeyDown={handleSpaceNameKeyDown}
        {...stylex.props(styles.titleInput)}
      />
    ) : undefined;

  const headerActions =
    activeView === "workspace" ? (
      <>
        {activeNode && isViewerRole ? (
          <Badge tone="neutral">
            <Eye size={11} aria-hidden="true" />
            <span>View only</span>
          </Badge>
        ) : activeNode && isNodeLocked ? (
          <Badge tone="neutral">
            <Lock size={11} aria-hidden="true" />
            <span>Locked</span>
          </Badge>
        ) : null}
        {activeNode && !isViewerRole ? (
          saveStatus === "error" ? (
            <span data-merak-autosave="error" {...stylex.props(styles.saveStatusError)}>
              Save failed
            </span>
          ) : saveStatus === "saving" || isDirty ? (
            <span data-merak-autosave="saving" {...stylex.props(styles.saveStatusText)}>
              Saving…
            </span>
          ) : saveStatus === "saved" ? (
            <span data-merak-autosave="saved" {...stylex.props(styles.saveStatusText)}>
              Saved
            </span>
          ) : null
        ) : null}
        {activeNode ? (
          <div
            ref={setEditorHeaderSlot}
            style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
          />
        ) : null}
        {activeNodeSpace ? (
          <Button
            type="button"
            data-variant="ghost"
            aria-label={`Share ${activeNodeSpace.name}`}
            onClick={() => setHeaderShareOpen(true)}
          >
            <Users size={14} />
            <span>
              {activeNodeSpace.visibility === "shared" && activeNodeSpace.memberCount > 1
                ? `Share (${activeNodeSpace.memberCount})`
                : "Share"}
            </span>
          </Button>
        ) : null}
        {activeNode ? (
          <Button
            type="button"
            data-variant="ghost"
            aria-label="所有更新和数据分析"
            aria-pressed={updatesOpen}
            title="所有更新和数据分析"
            onClick={() => setUpdatesOpen((prev) => !prev)}
          >
            <Clock size={14} />
          </Button>
        ) : null}
        {activeNode ? (
          <NodeMenuPopover
            node={activeNode}
            draftContent={effectiveDraftContent}
            onUpdateMeta={handleUpdateMeta}
            onOpenHistory={() => {
              setHistoryInitialVersion(null);
              setHistoryOpen(true);
            }}
            onOpenUpdates={() => setUpdatesOpen(true)}
          />
        ) : null}
      </>
    ) : undefined;

  return (
    <>
      <WorkbenchLayout
      spaces={spaces}
      activeView={activeView}
      onActiveViewChange={setActiveView}
      activeSpaceId={effectiveSpaceId}
      onActiveSpaceChange={setActiveSpaceId}
      selectedNodeId={selectedNodeId}
      onSelectNode={selectNodeAndFlush}
      theme={themeMode}
      onThemeChange={setThemeMode}
      editingContext={editingContextValue}
      onReloadRemoteNode={handleReloadRemoteNode}
      onCollabReset={handleCollabResetStable}
      reportPresenceActivityRef={reportPresenceActivityRef}
      headerTitle={headerTitle}
      headerActions={headerActions}
      rightPanel={
        activeNode ? (
          <NodeUpdatesPanel
            open={updatesOpen}
            onClose={() => setUpdatesOpen(false)}
            node={activeNode}
            spaceName={activeNodeSpace?.name}
            draftContent={effectiveDraftContent}
            onOpenVersionHistory={(version) => {
              setHistoryInitialVersion(version ?? null);
              setHistoryOpen(true);
            }}
          />
        ) : null
      }
      onNodeCreated={(created) => {
        setActiveSpaceId(created.spaceId);
        setSelectedNodeId(created.id);
      }}
      onNodeDeleted={(nodeId) => {
        if (selectedNodeId === nodeId) {
          setSelectedNodeId(null);
        }
      }}
      onSpaceLeft={handleSpaceLeft}
      onSignedOut={handleSignedOut}
    >
      {selectedNodeId && nodeQuery.isLoading ? (
        <div
          className="merak-doc-skeleton merak-doc-skeleton--page"
          role="status"
          aria-live="polite"
          aria-busy="true"
          aria-label="Loading document"
        >
          <div className="merak-doc-skeleton-title" />
          <div className="merak-doc-skeleton-line" style={{ width: "84%" }} />
          <div className="merak-doc-skeleton-line" style={{ width: "92%" }} />
          <div className="merak-doc-skeleton-line" style={{ width: "64%" }} />
          <div className="merak-doc-skeleton-gap" />
          <div className="merak-doc-skeleton-line" style={{ width: "88%" }} />
          <div className="merak-doc-skeleton-line" style={{ width: "74%" }} />
        </div>
      ) : activeNode && editorNodeValue ? (
        <div {...stylex.props(styles.editorContainer)}>
          <AssetEditorRouter
            key={`${activeNode.id}:${collabResetNonce}`}
            node={editorNodeValue}
            readOnly={isReadOnly}
            theme={resolvedTheme}
            onChange={handleContentChange}
            onSave={handleImmediateSave}
            onCollabProject={handleCollabProject}
            onEditActivity={handleEditActivityStable}
            onTitleChange={handleTitleChange}
            onTitleCommit={handleTitleCommit}
            onUpdateMeta={handleUpdateMeta}
            headerActionsContainer={editorHeaderSlot}
            onUploadMedia={handleUploadMediaStable}
            onCreateChild={handleCreateChild}
            onOpenNode={handleOpenNodeStable}
            resolveNode={resolveNodeStable}
          />
        </div>
      ) : (
        <EmptyState
          icon={<BrandLogo size="md" decorative />}
          title={effectiveSpaceId ? "Select or create an asset" : "Create your first space"}
          description={
            effectiveSpaceId
              ? "Pick any item from the sidebar tree or create a WYSIWYG Markdown page, Excalidraw board, HTML Artifact, or Infinite Canvas."
              : "Use the + button in Knowledge Base or Projects on the left sidebar to create a space."
          }
          action={
            effectiveSpaceId && activeSpace?.myRole !== "viewer" ? (
              <Inline gap="sm" wrap justify="center" xstyle={styles.emptyActions}>
                <Button
                  disabled={quickCreateMutation.isPending}
                  onClick={() =>
                    quickCreateMutation.mutate({
                      spaceId: effectiveSpaceId,
                      parentId: null,
                      type: "folder",
                      title: DEFAULT_TITLES.folder,
                    })
                  }
                  {...stylex.props(styles.emptyActionBtn)}
                >
                  <Folder size={14} />
                  <span>New Folder</span>
                </Button>
                <Button
                  data-variant="solid"
                  disabled={quickCreateMutation.isPending}
                  onClick={() =>
                    quickCreateMutation.mutate({
                      spaceId: effectiveSpaceId,
                      parentId: null,
                      type: "doc",
                      title: DEFAULT_TITLES.doc,
                    })
                  }
                  {...stylex.props(styles.emptyActionBtn)}
                >
                  <FileText size={14} />
                  <span>New Page</span>
                </Button>
                <Button
                  disabled={quickCreateMutation.isPending}
                  onClick={() =>
                    quickCreateMutation.mutate({
                      spaceId: effectiveSpaceId,
                      parentId: null,
                      type: "excalidraw",
                      title: DEFAULT_TITLES.excalidraw,
                    })
                  }
                  {...stylex.props(styles.emptyActionBtn)}
                >
                  <PenTool size={14} />
                  <span>Excalidraw</span>
                </Button>
                <Button
                  disabled={quickCreateMutation.isPending}
                  onClick={() =>
                    quickCreateMutation.mutate({
                      spaceId: effectiveSpaceId,
                      parentId: null,
                      type: "html",
                      title: DEFAULT_TITLES.html,
                    })
                  }
                  {...stylex.props(styles.emptyActionBtn)}
                >
                  <Blocks size={14} />
                  <span>HTML Artifact</span>
                </Button>
                <Button
                  disabled={quickCreateMutation.isPending}
                  onClick={() =>
                    quickCreateMutation.mutate({
                      spaceId: effectiveSpaceId,
                      parentId: null,
                      type: "canvas",
                      title: DEFAULT_TITLES.canvas,
                    })
                  }
                  {...stylex.props(styles.emptyActionBtn)}
                >
                  <Network size={14} />
                  <span>Canvas</span>
                </Button>
              </Inline>
            ) : undefined
          }
        />
      )}
      </WorkbenchLayout>
      {activeNode ? (
        <ThemeScope theme={themeMode}>
          <NodeHistoryDrawer
            open={historyOpen}
            onOpenChange={(nextOpen) => {
              setHistoryOpen(nextOpen);
              if (!nextOpen) {
                setHistoryInitialVersion(null);
              }
            }}
            node={activeNode}
            initialVersion={historyInitialVersion}
            readOnly={isViewerRole}
            onRestored={handleRevisionRestored}
          />
        </ThemeScope>
      ) : null}
      <SpaceShareDialog
        space={activeNodeSpace}
        open={headerShareOpen && Boolean(activeNodeSpace)}
        onOpenChange={setHeaderShareOpen}
        onLeftSpace={(leftId) => {
          setHeaderShareOpen(false);
          handleSpaceLeft(leftId);
        }}
      />
    </>
  );
}

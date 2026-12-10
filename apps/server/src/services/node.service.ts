import {
  applyTextEdits as applySharedTextEdits,
  type CreateNodeInput,
  DEFAULT_NODE_APPEARANCE,
  type MoveNodeInput,
  type NodeActorDto,
  type NodeAppearance,
  nodeAppearanceSchema,
  type NodeDetailDto,
  type NodeProperties,
  type NodePropertiesPatch,
  nodePropertiesSchema,
  type NodeRevisionDetailDto,
  type NodeRevisionDto,
  type NodeRevisionStatsDto,
  type NodeSummaryDto,
  type NodeTreeItemDto,
  type PatchDocInput,
  type RevisionEncoding,
  rankAfter,
  TextEditError,
  type UpdateNodeInput,
  type UpdateNodeRevisionInput,
} from "@merak/shared";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { MerakDb } from "../auth/index.js";
import {
  assertSpaceRole,
  canAccessSpace,
  hasMinSpaceRole,
  requireSpaceAccess,
  requireWritePermission,
} from "../auth/middleware.js";
import type { SpaceMemberRole } from "@merak/shared";
import type { CollabService } from "../collab/index.js";
import * as schema from "../db/schema.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
} from "./errors.js";
import {
  hashRevisionContent,
  type RevisionContentHash,
} from "./revision-store.js";
import type { RevisionBlobRepository } from "./revision-blob.repository.js";
import type {
  ApplyTextEditsInput,
  AuthContext,
  ListRevisionsOptions,
  MediaService,
  NodeService,
  RealtimeBroadcaster,
  SearchService,
} from "./types.js";

type NodeRow = typeof schema.nodes.$inferSelect;
type NodeRevisionRow = typeof schema.nodeRevisions.$inferSelect;
type SpaceRow = typeof schema.spaces.$inferSelect;

// With Zstd prefix deltas (~100B–1KB per edit), a 1-minute human coalesce window gives
// Notion-grade 1-minute timeline granularity while keeping storage tiny.
const HUMAN_COALESCE_WINDOW_MS = 60 * 1000;

function toNodeRevisionDto(
  row: NodeRevisionRow,
  userNames?: Map<string, string>,
  blobMeta?: { storedBytes?: number; encoding?: string },
): NodeRevisionDto {
  const actorName =
    row.actorType === "agent" && row.tokenName
      ? row.tokenName
      : (userNames?.get(row.actorId) ?? row.actorId);
  return {
    id: row.id,
    nodeId: row.nodeId,
    version: row.version,
    title: row.title,
    actorType: row.actorType,
    actorId: row.actorId,
    actorName,
    tokenId: row.tokenId,
    tokenName: row.tokenName,
    summary: row.summary,
    contentSha256: row.contentSha256,
    contentBytes: row.contentBytes,
    storedBytes: blobMeta?.storedBytes,
    encoding: blobMeta?.encoding as RevisionEncoding | undefined,
    editCount: row.editCount,
    isPinned: Boolean(row.isPinned),
    pinLabel: row.pinLabel ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toNodeRevisionDetailDto(
  row: NodeRevisionRow,
  content: string,
  userNames?: Map<string, string>,
  blobMeta?: { storedBytes?: number; encoding?: string },
): NodeRevisionDetailDto {
  return {
    ...toNodeRevisionDto(row, userNames, blobMeta),
    content,
  };
}

function compareLexo(a: { sortOrder: string; id: string }, b: { sortOrder: string; id: string }): number {
  if (a.sortOrder < b.sortOrder) return -1;
  if (a.sortOrder > b.sortOrder) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function parseAppearance(raw: string | null | undefined): NodeAppearance {
  if (!raw || raw === "{}") return { ...DEFAULT_NODE_APPEARANCE };
  try {
    const parsed = nodeAppearanceSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { ...DEFAULT_NODE_APPEARANCE };
  } catch {
    return { ...DEFAULT_NODE_APPEARANCE };
  }
}

function parseProperties(raw: string | null | undefined): NodeProperties {
  if (!raw || raw === "{}") return {};
  try {
    const parsed = nodePropertiesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function applyPropertiesPatch(
  base: NodeProperties,
  patch: NodePropertiesPatch,
): NodeProperties {
  const next: NodeProperties = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return nodePropertiesSchema.parse(next);
}

function buildCreatedByActor(row: NodeRow, userNames?: Map<string, string>): NodeActorDto {
  return {
    id: row.createdBy,
    name: userNames?.get(row.createdBy) ?? row.createdBy,
    type: "human",
  };
}

function buildUpdatedByActor(row: NodeRow, userNames?: Map<string, string>): NodeActorDto {
  const actorType = row.updatedActorType === "agent" ? "agent" : "human";
  const name =
    actorType === "agent" && row.updatedTokenName
      ? row.updatedTokenName
      : (userNames?.get(row.updatedBy) ?? row.updatedBy);
  return {
    id: row.updatedBy,
    name,
    type: actorType,
    tokenName: row.updatedTokenName,
  };
}

function toNodeSummaryDto(
  row: NodeRow,
  userNames?: Map<string, string>,
  hasChildren?: boolean,
): NodeSummaryDto {
  return {
    id: row.id,
    spaceId: row.spaceId,
    parentId: row.parentId,
    type: row.type,
    title: row.title,
    icon: row.icon,
    sortOrder: row.sortOrder,
    version: row.version,
    isLocked: row.isLocked,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    createdByActor: buildCreatedByActor(row, userNames),
    updatedByActor: buildUpdatedByActor(row, userNames),
    hasChildren,
  };
}

function toNodeDetailDto(
  row: NodeRow,
  hasChildren?: boolean,
  userNames?: Map<string, string>,
): NodeDetailDto {
  return {
    ...toNodeSummaryDto(row, userNames, hasChildren),
    content: row.content,
    appearance: parseAppearance(row.appearanceJson),
    properties: parseProperties(row.propertiesJson),
    deletedAt: row.deletedAt,
  };
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

export interface NodeServiceDeps {
  db: MerakDb;
  search: SearchService;
  media: MediaService;
  realtime: RealtimeBroadcaster;
  revisionBlobs: RevisionBlobRepository;
  collab?: CollabService;
  onDocUpdated?: (nodeId: string, content: string) => Promise<void>;
}

export function createNodeService(deps: NodeServiceDeps): NodeService {
  const { db, search, media, realtime, revisionBlobs, collab, onDocUpdated } = deps;

  async function runSerializedDocWrite<T>(
    nodeId: string,
    nodeType: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (collab && nodeType === "doc") {
      return collab.withNodeWriteLock(nodeId, fn);
    }
    return fn();
  }

  async function commitExternalNodeUpdate(
    node: NodeRow,
    setValues: Record<string, unknown>,
    whereClause: ReturnType<typeof and>,
  ): Promise<NodeRow> {
    if (collab && node.type === "doc") {
      const committed = await collab.commitExternalDocOverride<NodeRow>({
        nodeId: node.id,
        expectedGeneration: node.collabGeneration,
        expectedProjectedSeq: node.collabProjectedSeq,
        executePg: async (tx) => {
          const rows = await tx
            .update(schema.nodes)
            .set(setValues)
            .where(whereClause)
            .returning();
          return rows[0];
        },
        executeSqlite: (tx) =>
          tx.update(schema.nodes).set(setValues).where(whereClause).returning().get(),
      });
      if (!committed.ok) {
        throw new ConflictError(
          committed.reason === "CONCURRENT_COLLAB_EDIT"
            ? "Document received newer live edits; refresh and retry"
            : "Concurrent update conflict",
        );
      }
      return committed.row;
    }

    const updatedRows = await db
      .update(schema.nodes)
      .set(setValues)
      .where(whereClause)
      .returning();
    const updated = updatedRows[0];
    if (!updated) {
      throw new ConflictError("Concurrent update conflict");
    }
    return updated;
  }

  async function notifyExternalContentOverride(updated: NodeRow, ctx: AuthContext): Promise<void> {
    if (ctx.actorType === "agent") {
      realtime.pulseAgentPresence?.(updated.id, updated.spaceId, ctx);
    }
    // Only Markdown documents use CRDT state; non-doc editors rely on standard conflict banners to protect drafts.
    if (updated.type !== "doc") {
      return;
    }
    if (collab) {
      // Only clear superseded generations so edits already written into the new generation are preserved.
      await collab.clearNodeState(updated.id, updated.collabGeneration);
    }
    realtime.publish({
      type: "collab.sync.reset",
      spaceId: updated.spaceId,
      nodeId: updated.id,
      version: updated.version,
      collabGeneration: updated.collabGeneration,
      actorId: ctx.userId,
      actorType: ctx.actorType,
      actorLabel: ctx.tokenName,
    });
  }

  /**
   * Materializes committed Yjs edits into nodes.content when the originating browser disconnected
   * before sending its Markdown projection, so REST reads and MCP edits never observe stale text.
   */
  async function syncUnprojectedCollabContent(node: NodeRow): Promise<NodeRow> {
    if (!collab || node.type !== "doc") {
      return node;
    }

    const unprojected = await collab.getUnprojectedMarkdown(
      node.id,
      node.collabGeneration,
      node.collabProjectedSeq,
    );
    if (!unprojected) {
      return node;
    }

    if (unprojected.markdown === node.content) {
      const advanced = await db
        .update(schema.nodes)
        .set({ collabProjectedSeq: unprojected.latestSeq })
        .where(
          and(
            eq(schema.nodes.id, node.id),
            eq(schema.nodes.collabGeneration, node.collabGeneration),
            lt(schema.nodes.collabProjectedSeq, unprojected.latestSeq),
            isNull(schema.nodes.deletedAt),
          ),
        )
        .returning();
      collab.markProjectedSeq(node.id, node.collabGeneration, unprojected.latestSeq);
      return advanced[0] ?? node;
    }

    await ensureBaselineRevision(node);
    const now = new Date().toISOString();
    const authorId = unprojected.updatedBy ?? node.updatedBy ?? node.createdBy;

    const syncedRows = await db
      .update(schema.nodes)
      .set({
        content: unprojected.markdown,
        version: sql`${schema.nodes.version} + 1`,
        collabProjectedSeq: unprojected.latestSeq,
        updatedBy: authorId,
        updatedAt: now,
        updatedActorType: "human",
        updatedTokenName: null,
      })
      .where(
        and(
          eq(schema.nodes.id, node.id),
          eq(schema.nodes.type, "doc"),
          eq(schema.nodes.collabGeneration, node.collabGeneration),
          lt(schema.nodes.collabProjectedSeq, unprojected.latestSeq),
          isNull(schema.nodes.deletedAt),
        ),
      )
      .returning();

    const synced = syncedRows[0];
    if (!synced) {
      const freshRows = await db
        .select()
        .from(schema.nodes)
        .where(and(eq(schema.nodes.id, node.id), isNull(schema.nodes.deletedAt)))
        .limit(1);
      return freshRows[0] ?? node;
    }

    collab.markProjectedSeq(synced.id, synced.collabGeneration, synced.collabProjectedSeq);
    collab.updateRoomMeta(synced.id, { contentVersion: synced.version });

    await recordRevision(
      synced,
      { actorType: "human", userId: authorId },
      "update",
      { coalesce: true },
    );
    const syncedSearchPayload = {
      id: synced.id,
      spaceId: synced.spaceId,
      type: synced.type,
      title: synced.title,
      content: synced.content,
      properties: parseProperties(synced.propertiesJson),
    };
    if (search.scheduleIndexNode) {
      search.scheduleIndexNode(syncedSearchPayload);
    } else {
      await search.indexNode(syncedSearchPayload);
    }
    await media.syncRefsForNode(synced.id, synced.content);
    if (onDocUpdated) {
      await onDocUpdated(synced.id, synced.content);
    }

    realtime.publish({
      type: "node.updated",
      spaceId: synced.spaceId,
      nodeId: synced.id,
      version: synced.version,
      actorId: authorId,
      actorType: "human",
      source: "collab",
    });

    return synced;
  }

  if (collab) {
    collab.setOnNodeCompacted(async (nodeId) => {
      const rows = await db
        .select()
        .from(schema.nodes)
        .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
        .limit(1);
      const row = rows[0];
      if (row && row.type === "doc") {
        await syncUnprojectedCollabContent(row);
      }
    });
  }

  async function storeRevisionBlob(
    content: string,
    prehashed?: RevisionContentHash,
    candidateBaseSha256?: string | null,
  ) {
    return revisionBlobs.storeBlob(content, {
      prehashed,
      candidateBaseSha256,
    });
  }

  async function recordRevision(
    row: NodeRow,
    actor: {
      actorType: "human" | "agent";
      userId: string;
      tokenId?: string | null;
      tokenName?: string | null;
    },
    summary?: string | null,
    opts?: { coalesce?: boolean },
  ): Promise<void> {
    // Hash first so unchanged coalesced revisions skip compression and DB writes entirely.
    const prehashed = hashRevisionContent(row.content);

    // Fetch up to 2 most recent revisions:
    // - latest[0] is the candidate to coalesce into (if eligible) OR the delta base for a new revision
    // - latest[1] (prevStable) is the delta base when coalescing so overwritten drafts never form orphan delta chains
    const recentRows = await db
      .select()
      .from(schema.nodeRevisions)
      .where(eq(schema.nodeRevisions.nodeId, row.id))
      .orderBy(desc(schema.nodeRevisions.version))
      .limit(2);

    const latest = recentRows[0];
    const prevStable = recentRows[1];

    if (opts?.coalesce && actor.actorType === "human" && summary === "update") {
      if (
        latest &&
        !latest.isPinned &&
        latest.actorType === "human" &&
        latest.actorId === actor.userId &&
        latest.summary === "update"
      ) {
        const latestTime = Date.parse(latest.updatedAt || latest.createdAt);
        const nowTime = Date.parse(row.updatedAt);
        if (
          Number.isFinite(latestTime) &&
          Number.isFinite(nowTime) &&
          nowTime - latestTime <= HUMAN_COALESCE_WINDOW_MS
        ) {
          if (latest.contentSha256 === prehashed.sha256 && latest.title === row.title) {
            return;
          }
          // Anchor coalesced writes on prevStable (not the overwritten latest) so abandoned
          // intermediate draft blobs become zero-in-degree leaves that GC can sweep immediately.
          const blob = await storeRevisionBlob(
            row.content,
            prehashed,
            prevStable?.contentSha256 ?? null,
          );
          await db
            .update(schema.nodeRevisions)
            .set({
              version: row.version,
              title: row.title,
              contentSha256: blob.sha256,
              contentBytes: blob.rawBytes,
              editCount: latest.editCount + 1,
              updatedAt: row.updatedAt,
            })
            .where(eq(schema.nodeRevisions.id, latest.id));
          return;
        }
      }
    }

    const blob = await storeRevisionBlob(
      row.content,
      prehashed,
      latest?.contentSha256 ?? null,
    );
    await db
      .insert(schema.nodeRevisions)
      .values({
        id: `rev_${nanoid(16)}`,
        nodeId: row.id,
        version: row.version,
        title: row.title,
        contentSha256: blob.sha256,
        contentBytes: blob.rawBytes,
        actorType: actor.actorType,
        actorId: actor.userId,
        tokenId: actor.tokenId ?? null,
        tokenName: actor.tokenName ?? null,
        summary: summary ?? null,
        editCount: 1,
        isPinned: false,
        pinLabel: null,
        createdAt: row.updatedAt,
        updatedAt: row.updatedAt,
      })
      .onConflictDoNothing({
        target: [schema.nodeRevisions.nodeId, schema.nodeRevisions.version],
      });
  }

  async function ensureBaselineRevision(node: NodeRow): Promise<void> {
    const existing = await db
      .select({ id: schema.nodeRevisions.id })
      .from(schema.nodeRevisions)
      .where(eq(schema.nodeRevisions.nodeId, node.id))
      .limit(1);
    if (existing.length > 0) return;

    await recordRevision(
      node,
      {
        actorType: node.updatedActorType === "agent" ? "agent" : "human",
        userId: node.updatedBy,
        tokenName: node.updatedTokenName,
      },
      "baseline snapshot",
    );
  }

  async function assertSpaceAccess(
    ctx: AuthContext,
    spaceId: string,
    minRole: SpaceMemberRole,
  ): Promise<SpaceRow> {
    const { space } = await assertSpaceRole(db, ctx, spaceId, minRole);
    return space;
  }

  async function findAccessibleNode(
    ctx: AuthContext,
    nodeId: string,
    opts?: { includeDeleted?: boolean; minRole?: SpaceMemberRole },
  ): Promise<{ node: NodeRow; space: SpaceRow; role: SpaceMemberRole } | null> {
    const rows = await db
      .select({
        node: schema.nodes,
        space: schema.spaces,
        role: schema.spaceMembers.role,
      })
      .from(schema.nodes)
      .innerJoin(schema.spaces, eq(schema.nodes.spaceId, schema.spaces.id))
      .innerJoin(
        schema.spaceMembers,
        and(
          eq(schema.spaceMembers.spaceId, schema.spaces.id),
          eq(schema.spaceMembers.userId, ctx.userId),
        ),
      )
      .where(eq(schema.nodes.id, nodeId))
      .limit(1);

    const record = rows[0];
    if (!record) return null;
    if (!opts?.includeDeleted && record.node.deletedAt !== null) {
      return null;
    }

    requireSpaceAccess(ctx, record.space.id);
    const role = record.role as SpaceMemberRole;
    const minRole = opts?.minRole ?? "viewer";
    if (!hasMinSpaceRole(role, minRole)) {
      throw new ForbiddenError("You do not have edit permission in this project");
    }
    if (minRole !== "viewer") {
      requireWritePermission(ctx);
    }

    return { node: record.node, space: record.space, role };
  }

  async function hasActiveChildren(nodeId: string): Promise<boolean> {
    const rows = await db
      .select({ id: schema.nodes.id })
      .from(schema.nodes)
      .where(
        and(eq(schema.nodes.parentId, nodeId), isNull(schema.nodes.deletedAt)),
      )
      .limit(1);
    return rows.length > 0;
  }

  async function resolveUserNames(
    userIds: Iterable<string>,
  ): Promise<Map<string, string>> {
    const unique = [...new Set([...userIds].filter((id) => Boolean(id)))];
    const map = new Map<string, string>();
    if (unique.length === 0) return map;

    const rows = await db
      .select({
        id: schema.user.id,
        name: schema.user.name,
        email: schema.user.email,
      })
      .from(schema.user)
      .where(inArray(schema.user.id, unique));

    for (const row of rows) {
      map.set(row.id, row.name || row.email || row.id);
    }
    return map;
  }

  function assertNodeUnlocked(
    ctx: AuthContext,
    node: NodeRow,
    opts?: { allowHumanUnlockOnly?: boolean },
  ): void {
    if (!node.isLocked) return;
    if (ctx.actorType === "agent") {
      throw new ForbiddenError(
        "Node is locked. Ask a workspace member to unlock the page in Merak before editing.",
        { nodeId: node.id, isLocked: true },
        "NODE_LOCKED",
      );
    }
    if (!opts?.allowHumanUnlockOnly) {
      throw new ForbiddenError(
        "Node is locked. Unlock the page before editing.",
        { nodeId: node.id, isLocked: true },
        "NODE_LOCKED",
      );
    }
  }

  return {
    async getTree(
      ctx: AuthContext,
      spaceId: string,
    ): Promise<NodeTreeItemDto[]> {
      await assertSpaceAccess(ctx, spaceId, "viewer");

      const rows = await db
        .select()
        .from(schema.nodes)
        .where(
          and(eq(schema.nodes.spaceId, spaceId), isNull(schema.nodes.deletedAt)),
        )
        .orderBy(asc(schema.nodes.sortOrder), asc(schema.nodes.createdAt));

      const userNames = await resolveUserNames(
        rows.flatMap((row) => [row.createdBy, row.updatedBy]),
      );

      const itemMap = new Map<string, NodeTreeItemDto>();
      for (const row of rows) {
        itemMap.set(row.id, {
          ...toNodeSummaryDto(row, userNames, false),
          children: [],
        });
      }

      const roots: NodeTreeItemDto[] = [];
      for (const item of itemMap.values()) {
        if (item.parentId && itemMap.has(item.parentId)) {
          const parent = itemMap.get(item.parentId)!;
          parent.children.push(item);
        } else {
          roots.push(item);
        }
      }

      const sortTree = (items: NodeTreeItemDto[]): void => {
        items.sort(compareLexo);
        for (const item of items) {
          item.hasChildren = item.children.length > 0;
          if (item.children.length > 0) {
            sortTree(item.children);
          }
        }
      };

      sortTree(roots);
      return roots;
    },

    async getNode(
      ctx: AuthContext,
      nodeId: string,
    ): Promise<NodeDetailDto | null> {
      const record = await findAccessibleNode(ctx, nodeId, { minRole: "viewer" });
      if (!record) return null;
      const node = await syncUnprojectedCollabContent(record.node);
      const [childrenExist, userNames] = await Promise.all([
        hasActiveChildren(nodeId),
        resolveUserNames([node.createdBy, node.updatedBy]),
      ]);
      return toNodeDetailDto(node, childrenExist, userNames);
    },

    async createNode(
      ctx: AuthContext,
      input: CreateNodeInput,
    ): Promise<NodeDetailDto> {
      const space = await assertSpaceAccess(ctx, input.spaceId, "editor");

      const parentId = input.parentId ?? null;
      if (parentId !== null) {
        const parentRows = await db
          .select({ id: schema.nodes.id })
          .from(schema.nodes)
          .where(
            and(
              eq(schema.nodes.id, parentId),
              eq(schema.nodes.spaceId, space.id),
              isNull(schema.nodes.deletedAt),
            ),
          )
          .limit(1);

        if (parentRows.length === 0) {
          throw new BadRequestError("Parent node not found in target space");
        }
      }

      let sortOrder = input.sortOrder;
      if (!sortOrder) {
        const siblings = await db
          .select({ sortOrder: schema.nodes.sortOrder })
          .from(schema.nodes)
          .where(
            and(
              eq(schema.nodes.spaceId, space.id),
              parentId === null
                ? isNull(schema.nodes.parentId)
                : eq(schema.nodes.parentId, parentId),
              isNull(schema.nodes.deletedAt),
            ),
          );

        let maxSort: string | null = null;
        for (const sibling of siblings) {
          if (maxSort === null || sibling.sortOrder > maxSort) {
            maxSort = sibling.sortOrder;
          }
        }
        sortOrder = rankAfter(maxSort);
      }

      const id = `nod_${nanoid(16)}`;
      const now = new Date().toISOString();
      const content = input.content ?? "";
      const appearance = { ...DEFAULT_NODE_APPEARANCE, ...(input.appearance ?? {}) };
      const properties = input.properties ?? {};

      const row: NodeRow = {
        id,
        spaceId: space.id,
        parentId,
        type: input.type,
        title: input.title,
        icon: input.icon ?? null,
        sortOrder,
        content,
        version: 1,
        collabGeneration: 1,
        collabProjectedSeq: 0,
        isLocked: false,
        appearanceJson: JSON.stringify(appearance),
        propertiesJson: JSON.stringify(properties),
        updatedActorType: ctx.actorType,
        updatedTokenName: ctx.tokenName ?? null,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };

      await db.insert(schema.nodes).values(row);
      await recordRevision(row, ctx, "created");

      await search.indexNode({
        id: row.id,
        spaceId: row.spaceId,
        type: row.type,
        title: row.title,
        content: row.content,
        properties,
      });

      await media.syncRefsForNode(row.id, row.content);

      realtime.publish({
        type: "node.created",
        spaceId: row.spaceId,
        nodeId: row.id,
        parentId: row.parentId,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
      });

      const userNames = await resolveUserNames([row.createdBy, row.updatedBy]);
      return toNodeDetailDto(row, false, userNames);
    },

    async updateNode(
      ctx: AuthContext,
      nodeId: string,
      input: UpdateNodeInput,
    ): Promise<NodeDetailDto> {
      const record = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      let { node } = record;
      if (ctx.actorType === "agent" && input.isLocked !== undefined) {
        throw new ForbiddenError(
          "Only workspace members can lock or unlock a node",
          { nodeId: node.id, isLocked: node.isLocked },
          "NODE_LOCKED",
        );
      }

      const hasContentEdit = input.title !== undefined || input.content !== undefined;
      const hasStrictEdit =
        hasContentEdit || input.icon !== undefined || input.properties !== undefined;
      const hasPropertiesPatch =
        input.propertiesPatch !== undefined &&
        Object.keys(input.propertiesPatch).length > 0;
      const hasSemanticEdit = hasStrictEdit || hasPropertiesPatch;

      if (node.isLocked) {
        if (ctx.actorType === "agent") {
          assertNodeUnlocked(ctx, node);
        } else if (input.isLocked !== false && hasSemanticEdit) {
          assertNodeUnlocked(ctx, node);
        }
      }

      const hasMetadataEdit =
        input.title !== undefined ||
        input.icon !== undefined ||
        input.isLocked !== undefined ||
        input.appearance !== undefined ||
        input.properties !== undefined ||
        hasPropertiesPatch;

      // CRDT projections are strictly content-only human writes for Markdown docs, fenced by collabGeneration & collabSeq.
      const isCollabProjection =
        input.collabSync === true &&
        ctx.actorType === "human" &&
        node.type === "doc" &&
        input.content !== undefined &&
        !hasMetadataEdit;

      if (isCollabProjection) {
        const targetGen = input.collabGeneration ?? node.collabGeneration;
        if (targetGen !== node.collabGeneration) {
          throw new ConflictError(
            `Stale collaboration generation: expected ${targetGen}, current ${node.collabGeneration}`,
            {
              expectedGeneration: targetGen,
              currentGeneration: node.collabGeneration,
            },
          );
        }

        let incomingSeq = input.collabSeq ?? 0;
        if (collab) {
          const maxCommittedSeq = await collab.getLatestCommittedSeq(node.id, targetGen);
          if (maxCommittedSeq > 0 && incomingSeq > maxCommittedSeq) {
            incomingSeq = maxCommittedSeq;
          }
        }
        // Only accept strictly newer acknowledged Yjs sequences so offline/stale saves never overwrite projected Markdown.
        if (incomingSeq <= node.collabProjectedSeq) {
          const [childrenExist, userNames] = await Promise.all([
            hasActiveChildren(node.id),
            resolveUserNames([node.createdBy, node.updatedBy]),
          ]);
          return toNodeDetailDto(node, childrenExist, userNames);
        }

        await ensureBaselineRevision(node);
        const now = new Date().toISOString();

        const projectedRows = await db
          .update(schema.nodes)
          .set({
            content: input.content!,
            version: sql`${schema.nodes.version} + 1`,
            collabProjectedSeq: incomingSeq,
            updatedBy: ctx.userId,
            updatedAt: now,
            updatedActorType: ctx.actorType,
            updatedTokenName: ctx.tokenName ?? null,
          })
          .where(
            and(
              eq(schema.nodes.id, nodeId),
              eq(schema.nodes.type, "doc"),
              eq(schema.nodes.isLocked, false),
              eq(schema.nodes.collabGeneration, targetGen),
              lt(schema.nodes.collabProjectedSeq, incomingSeq),
              isNull(schema.nodes.deletedAt),
            ),
          )
          .returning();

        const projected = projectedRows[0];
        if (!projected) {
          // Either locked, generation reset, or superseded by an equal/higher collabSeq projection concurrently.
          const latestRows = await db
            .select()
            .from(schema.nodes)
            .where(and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)))
            .limit(1);
          const latest = latestRows[0];
          if (
            latest &&
            !latest.isLocked &&
            latest.collabGeneration === targetGen &&
            latest.collabProjectedSeq >= incomingSeq
          ) {
            const [childrenExist, userNames] = await Promise.all([
              hasActiveChildren(latest.id),
              resolveUserNames([latest.createdBy, latest.updatedBy]),
            ]);
            return toNodeDetailDto(latest, childrenExist, userNames);
          }
          throw new ConflictError("Stale collaboration projection");
        }

        collab?.markProjectedSeq(projected.id, targetGen, incomingSeq);
        collab?.updateRoomMeta(projected.id, { contentVersion: projected.version });
        await recordRevision(projected, ctx, "update", { coalesce: true });
        const projectedSearchPayload = {
          id: projected.id,
          spaceId: projected.spaceId,
          type: projected.type,
          title: projected.title,
          content: projected.content,
          properties: parseProperties(projected.propertiesJson),
        };
        if (search.scheduleIndexNode) {
          search.scheduleIndexNode(projectedSearchPayload);
        } else {
          await search.indexNode(projectedSearchPayload);
        }
        await media.syncRefsForNode(projected.id, projected.content);
        if (onDocUpdated) {
          await onDocUpdated(projected.id, projected.content);
        }

        realtime.publish({
          type: "node.updated",
          spaceId: projected.spaceId,
          nodeId: projected.id,
          version: projected.version,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
          source: "collab",
        });

        const [childrenExist, userNames] = await Promise.all([
          hasActiveChildren(projected.id),
          resolveUserNames([projected.createdBy, projected.updatedBy]),
        ]);
        return toNodeDetailDto(projected, childrenExist, userNames);
      }

      const isExternalDocContentOverride =
        input.content !== undefined && !isCollabProjection && node.type === "doc";

      const { updated, nextProperties } = await runSerializedDocWrite(
        nodeId,
        isExternalDocContentOverride ? "doc" : "other",
        async () => {
          if (isExternalDocContentOverride) {
            const freshRecord = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
            if (!freshRecord) {
              throw new NotFoundError("Node not found");
            }
            node = await syncUnprojectedCollabContent(freshRecord.node);
            if (node.isLocked) {
              if (ctx.actorType === "agent") {
                assertNodeUnlocked(ctx, node);
              } else if (input.isLocked !== false && hasSemanticEdit) {
                assertNodeUnlocked(ctx, node);
              }
            }
          }

          if (
            hasStrictEdit &&
            input.expectedVersion !== undefined &&
            node.version !== input.expectedVersion
          ) {
            throw new ConflictError(
              `Version conflict: expected ${input.expectedVersion}, current ${node.version}`,
              {
                expectedVersion: input.expectedVersion,
                currentVersion: node.version,
                updatedBy: node.updatedBy,
                updatedAt: node.updatedAt,
              },
            );
          }

          if (hasContentEdit) {
            await ensureBaselineRevision(node);
          }

          const nextTitle = input.title ?? node.title;
          const nextIcon = input.icon !== undefined ? input.icon : node.icon;
          const nextContent = input.content !== undefined ? input.content : node.content;
          const nextIsLocked = input.isLocked !== undefined ? input.isLocked : node.isLocked;
          const nextAppearance =
            input.appearance !== undefined
              ? { ...parseAppearance(node.appearanceJson), ...input.appearance }
              : parseAppearance(node.appearanceJson);

          let computedProperties = parseProperties(node.propertiesJson);
          if (input.properties !== undefined) {
            computedProperties = input.properties;
          }
          if (hasPropertiesPatch) {
            computedProperties = applyPropertiesPatch(computedProperties, input.propertiesPatch!);
          }

          const nextVersion = hasStrictEdit ? node.version + 1 : node.version;
          const bumpsCollabGeneration = node.type === "doc" && input.content !== undefined;
          const now = new Date().toISOString();

          const whereClause = hasStrictEdit
            ? and(
                eq(schema.nodes.id, nodeId),
                eq(schema.nodes.version, node.version),
                isNull(schema.nodes.deletedAt),
              )
            : and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt));

          const setValues = {
            title: nextTitle,
            icon: nextIcon,
            content: nextContent,
            isLocked: nextIsLocked,
            appearanceJson: JSON.stringify(nextAppearance),
            propertiesJson: JSON.stringify(computedProperties),
            version: nextVersion,
            ...(bumpsCollabGeneration
              ? {
                  collabGeneration: node.collabGeneration + 1,
                  collabProjectedSeq: 0,
                }
              : {}),
            ...(hasSemanticEdit
              ? {
                  updatedBy: ctx.userId,
                  updatedAt: now,
                  updatedActorType: ctx.actorType,
                  updatedTokenName: ctx.tokenName ?? null,
                }
              : {}),
          };

          const committed = isExternalDocContentOverride
            ? await commitExternalNodeUpdate(node, setValues, whereClause)
            : await (async () => {
                const updatedRows = await db
                  .update(schema.nodes)
                  .set(setValues)
                  .where(whereClause)
                  .returning();
                const row = updatedRows[0];
                if (!row) {
                  throw new ConflictError("Concurrent update conflict");
                }
                return row;
              })();

          return { updated: committed, nextProperties: computedProperties };
        },
      );

      if (updated.type === "doc") {
        collab?.updateRoomMeta(updated.id, {
          contentVersion: updated.version,
          isLocked: updated.isLocked,
        });
      }

      if (hasContentEdit) {
        await recordRevision(updated, ctx, "update", { coalesce: true });
      }

      if (hasContentEdit || input.properties !== undefined || hasPropertiesPatch) {
        await search.indexNode({
          id: updated.id,
          spaceId: updated.spaceId,
          type: updated.type,
          title: updated.title,
          content: updated.content,
          properties: nextProperties,
        });
      }

      if (input.content !== undefined) {
        await media.syncRefsForNode(updated.id, updated.content);
        if (updated.type === "doc" && onDocUpdated) {
          await onDocUpdated(updated.id, updated.content);
        }
        await notifyExternalContentOverride(updated, ctx);
      }

      realtime.publish({
        type: "node.updated",
        spaceId: updated.spaceId,
        nodeId: updated.id,
        version: updated.version,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
        source: ctx.actorType === "agent" ? "mcp" : "api",
      });

      const [childrenExist, userNames] = await Promise.all([
        hasActiveChildren(updated.id),
        resolveUserNames([updated.createdBy, updated.updatedBy]),
      ]);
      return toNodeDetailDto(updated, childrenExist, userNames);
    },

    async patchDoc(
      ctx: AuthContext,
      nodeId: string,
      input: PatchDocInput,
    ): Promise<NodeDetailDto> {
      const initialRecord = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
      if (!initialRecord) {
        throw new NotFoundError("Node not found");
      }

      const updated = await runSerializedDocWrite(nodeId, initialRecord.node.type, async () => {
        const record = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
        if (!record) {
          throw new NotFoundError("Node not found");
        }
        const node = await syncUnprojectedCollabContent(record.node);
        assertNodeUnlocked(ctx, node);
        if (
          input.expectedVersion !== undefined &&
          node.version !== input.expectedVersion
        ) {
          throw new ConflictError(
            `Version conflict: expected ${input.expectedVersion}, current ${node.version}`,
            {
              expectedVersion: input.expectedVersion,
              currentVersion: node.version,
              updatedBy: node.updatedBy,
              updatedAt: node.updatedAt,
            },
          );
        }

        const occurrences = countOccurrences(node.content, input.oldText);
        if (occurrences === 0) {
          throw new UnprocessableEntityError("Target text not found in document");
        }
        if (occurrences > 1 && !input.replaceAll) {
          throw new UnprocessableEntityError(
            `Target text matched ${occurrences} times; set replaceAll: true or provide more context`,
          );
        }

        await ensureBaselineRevision(node);

        let nextContent: string;
        if (input.replaceAll) {
          nextContent = node.content.split(input.oldText).join(input.newText);
        } else {
          const idx = node.content.indexOf(input.oldText);
          nextContent =
            node.content.slice(0, idx) +
            input.newText +
            node.content.slice(idx + input.oldText.length);
        }

        const nextVersion = node.version + 1;
        const now = new Date().toISOString();

        return commitExternalNodeUpdate(
          node,
          {
            content: nextContent,
            version: nextVersion,
            ...(node.type === "doc"
              ? {
                  collabGeneration: node.collabGeneration + 1,
                  collabProjectedSeq: 0,
                }
              : {}),
            updatedBy: ctx.userId,
            updatedAt: now,
            updatedActorType: ctx.actorType,
            updatedTokenName: ctx.tokenName ?? null,
          },
          and(
            eq(schema.nodes.id, nodeId),
            eq(schema.nodes.version, node.version),
            isNull(schema.nodes.deletedAt),
          ),
        );
      });

      await recordRevision(updated, ctx, "patch");

      await search.indexNode({
        id: updated.id,
        spaceId: updated.spaceId,
        type: updated.type,
        title: updated.title,
        content: updated.content,
        properties: parseProperties(updated.propertiesJson),
      });

      await media.syncRefsForNode(updated.id, updated.content);
      if (updated.type === "doc" && onDocUpdated) {
        await onDocUpdated(updated.id, updated.content);
      }
      await notifyExternalContentOverride(updated, ctx);

      realtime.publish({
        type: "node.updated",
        spaceId: updated.spaceId,
        nodeId: updated.id,
        version: updated.version,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
        source: ctx.actorType === "agent" ? "mcp" : "api",
      });

      const [childrenExist, userNames] = await Promise.all([
        hasActiveChildren(updated.id),
        resolveUserNames([updated.createdBy, updated.updatedBy]),
      ]);
      return toNodeDetailDto(updated, childrenExist, userNames);
    },

    async applyTextEdits(
      ctx: AuthContext,
      nodeId: string,
      input: ApplyTextEditsInput,
    ): Promise<NodeDetailDto> {
      const initialRecord = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
      if (!initialRecord) {
        throw new NotFoundError("Node not found");
      }

      const updated = await runSerializedDocWrite(nodeId, initialRecord.node.type, async () => {
        const record = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
        if (!record) {
          throw new NotFoundError("Node not found");
        }
        const node = await syncUnprojectedCollabContent(record.node);
        assertNodeUnlocked(ctx, node);
        if (input.allowedTypes && !input.allowedTypes.includes(node.type)) {
          throw new BadRequestError(
            `Node "${nodeId}" has type "${node.type}", expected one of: ${input.allowedTypes.join(", ")}.`,
          );
        }

        if (
          input.expectedVersion !== undefined &&
          node.version !== input.expectedVersion
        ) {
          throw new ConflictError(
            `Version conflict: expected ${input.expectedVersion}, current ${node.version}`,
            {
              expectedVersion: input.expectedVersion,
              currentVersion: node.version,
              updatedBy: node.updatedBy,
              updatedAt: node.updatedAt,
            },
          );
        }

        let nextContent = node.content;
        if (input.edits.length > 0) {
          try {
            nextContent = applySharedTextEdits(node.content, input.edits).content;
          } catch (err) {
            if (err instanceof TextEditError) {
              throw new UnprocessableEntityError(err.message, {
                editCode: err.code,
                ...err.details,
              });
            }
            throw err;
          }
        }

        await ensureBaselineRevision(node);

        const nextTitle = input.title ?? node.title;
        const nextIcon = input.icon !== undefined ? input.icon : node.icon;
        const nextVersion = node.version + 1;
        const now = new Date().toISOString();

        return commitExternalNodeUpdate(
          node,
          {
            title: nextTitle,
            icon: nextIcon,
            content: nextContent,
            version: nextVersion,
            ...(node.type === "doc"
              ? {
                  collabGeneration: node.collabGeneration + 1,
                  collabProjectedSeq: 0,
                }
              : {}),
            updatedBy: ctx.userId,
            updatedAt: now,
            updatedActorType: ctx.actorType,
            updatedTokenName: ctx.tokenName ?? null,
          },
          and(
            eq(schema.nodes.id, nodeId),
            eq(schema.nodes.version, node.version),
            isNull(schema.nodes.deletedAt),
          ),
        );
      });

      await recordRevision(updated, ctx, input.summary ?? `batch edit (${input.edits.length} ops)`);

      await search.indexNode({
        id: updated.id,
        spaceId: updated.spaceId,
        type: updated.type,
        title: updated.title,
        content: updated.content,
        properties: parseProperties(updated.propertiesJson),
      });

      await media.syncRefsForNode(updated.id, updated.content);
      if (updated.type === "doc" && onDocUpdated) {
        await onDocUpdated(updated.id, updated.content);
      }
      await notifyExternalContentOverride(updated, ctx);

      realtime.publish({
        type: "node.updated",
        spaceId: updated.spaceId,
        nodeId: updated.id,
        version: updated.version,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
        source: ctx.actorType === "agent" ? "mcp" : "api",
      });

      const [childrenExist, userNames] = await Promise.all([
        hasActiveChildren(updated.id),
        resolveUserNames([updated.createdBy, updated.updatedBy]),
      ]);
      return toNodeDetailDto(updated, childrenExist, userNames);
    },

    async moveNode(
      ctx: AuthContext,
      nodeId: string,
      input: MoveNodeInput,
    ): Promise<NodeDetailDto> {
      const record = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const { node } = record;
      const targetParentId = input.parentId ?? null;

      if (targetParentId === nodeId) {
        throw new BadRequestError("Cannot move a node under itself");
      }

      if (targetParentId !== null) {
        const spaceNodes = await db
          .select({
            id: schema.nodes.id,
            parentId: schema.nodes.parentId,
          })
          .from(schema.nodes)
          .where(
            and(
              eq(schema.nodes.spaceId, node.spaceId),
              isNull(schema.nodes.deletedAt),
            ),
          );

        const parentById = new Map<string, string | null>();
        for (const row of spaceNodes) {
          parentById.set(row.id, row.parentId);
        }

        if (!parentById.has(targetParentId)) {
          throw new BadRequestError("Target parent node not found in space");
        }

        const visited = new Set<string>([nodeId]);
        let cursor: string | null = targetParentId;
        while (cursor !== null) {
          if (visited.has(cursor)) {
            throw new BadRequestError(
              "Cannot move a node under its own descendant",
            );
          }
          visited.add(cursor);
          cursor = parentById.get(cursor) ?? null;
        }
      }

      const nextVersion = node.version + 1;
      const now = new Date().toISOString();

      const updatedRows = await db
        .update(schema.nodes)
        .set({
          parentId: targetParentId,
          sortOrder: input.sortOrder,
          version: nextVersion,
          updatedBy: ctx.userId,
          updatedAt: now,
        })
        .where(
          and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt)),
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        throw new NotFoundError("Node not found");
      }

      realtime.publish({
        type: "tree.changed",
        spaceId: updated.spaceId,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
      });

      const childrenExist = await hasActiveChildren(updated.id);
      const userNames = await resolveUserNames([updated.createdBy, updated.updatedBy]);
      return toNodeDetailDto(updated, childrenExist, userNames);
    },

    async softDeleteNode(ctx: AuthContext, nodeId: string): Promise<void> {
      const record = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const { node } = record;
      assertNodeUnlocked(ctx, node);
      const activeNodes = await db
        .select({
          id: schema.nodes.id,
          parentId: schema.nodes.parentId,
        })
        .from(schema.nodes)
        .where(
          and(
            eq(schema.nodes.spaceId, node.spaceId),
            isNull(schema.nodes.deletedAt),
          ),
        );

      const childrenMap = new Map<string, string[]>();
      for (const n of activeNodes) {
        if (n.parentId) {
          let list = childrenMap.get(n.parentId);
          if (!list) {
            list = [];
            childrenMap.set(n.parentId, list);
          }
          list.push(n.id);
        }
      }

      const toDelete: string[] = [];
      const queue: string[] = [nodeId];
      while (queue.length > 0) {
        const current = queue.shift()!;
        toDelete.push(current);
        const kids = childrenMap.get(current);
        if (kids) {
          queue.push(...kids);
        }
      }

      const now = new Date().toISOString();
      await db
        .update(schema.nodes)
        .set({
          deletedAt: now,
          updatedBy: ctx.userId,
          updatedAt: now,
        })
        .where(inArray(schema.nodes.id, toDelete));

      for (const id of toDelete) {
        collab?.invalidateRoom(id);
        await search.removeNode(id);
        await media.syncRefsForNode(id, "");
      }

      realtime.publish({
        type: "node.deleted",
        spaceId: node.spaceId,
        nodeId,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
      });
    },

    async restoreNode(
      ctx: AuthContext,
      nodeId: string,
    ): Promise<NodeDetailDto> {
      const record = await findAccessibleNode(ctx, nodeId, {
        includeDeleted: true,
        minRole: "editor",
      });
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const { node } = record;
      if (node.deletedAt === null) {
        const [childrenExist, userNames] = await Promise.all([
          hasActiveChildren(node.id),
          resolveUserNames([node.createdBy, node.updatedBy]),
        ]);
        return toNodeDetailDto(node, childrenExist, userNames);
      }

      const deletedTimestamp = node.deletedAt;

      let nextParentId = node.parentId;
      if (nextParentId !== null) {
        const parentRows = await db
          .select({ id: schema.nodes.id, deletedAt: schema.nodes.deletedAt })
          .from(schema.nodes)
          .where(
            and(
              eq(schema.nodes.id, nextParentId),
              eq(schema.nodes.spaceId, node.spaceId),
            ),
          )
          .limit(1);

        const parent = parentRows[0];
        if (!parent || parent.deletedAt !== null) {
          nextParentId = null;
        }
      }

      // Collect descendants that were soft-deleted in the same cascade batch.
      const sameBatchDeleted = await db
        .select()
        .from(schema.nodes)
        .where(
          and(
            eq(schema.nodes.spaceId, node.spaceId),
            eq(schema.nodes.deletedAt, deletedTimestamp),
          ),
        );

      const childrenByParent = new Map<string, NodeRow[]>();
      for (const row of sameBatchDeleted) {
        if (row.parentId) {
          let list = childrenByParent.get(row.parentId);
          if (!list) {
            list = [];
            childrenByParent.set(row.parentId, list);
          }
          list.push(row);
        }
      }

      const descendantsToRestore: NodeRow[] = [];
      const queue: string[] = [node.id];
      while (queue.length > 0) {
        const current = queue.shift()!;
        const kids = childrenByParent.get(current) ?? [];
        for (const kid of kids) {
          descendantsToRestore.push(kid);
          queue.push(kid.id);
        }
      }

      const now = new Date().toISOString();
      const restoredRootRows = await db
        .update(schema.nodes)
        .set({
          parentId: nextParentId,
          deletedAt: null,
          updatedBy: ctx.userId,
          updatedAt: now,
        })
        .where(eq(schema.nodes.id, node.id))
        .returning();

      const restoredRoot = restoredRootRows[0]!;

      if (descendantsToRestore.length > 0) {
        await db
          .update(schema.nodes)
          .set({
            deletedAt: null,
            updatedBy: ctx.userId,
            updatedAt: now,
          })
          .where(
            inArray(
              schema.nodes.id,
              descendantsToRestore.map((d) => d.id),
            ),
          );
      }

      const allRestored = [restoredRoot, ...descendantsToRestore];
      for (const item of allRestored) {
        await search.indexNode({
          id: item.id,
          spaceId: item.spaceId,
          type: item.type,
          title: item.title,
          content: item.content,
          properties: parseProperties(item.propertiesJson),
        });
        await media.syncRefsForNode(item.id, item.content);
      }

      realtime.publish({
        type: "node.created",
        spaceId: restoredRoot.spaceId,
        nodeId: restoredRoot.id,
        parentId: restoredRoot.parentId,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
      });

      const [childrenExist, userNames] = await Promise.all([
        hasActiveChildren(restoredRoot.id),
        resolveUserNames([restoredRoot.createdBy, restoredRoot.updatedBy]),
      ]);
      return toNodeDetailDto(restoredRoot, childrenExist, userNames);
    },

    async listTrash(
      ctx: AuthContext,
      spaceId?: string,
    ): Promise<NodeDetailDto[]> {
      if (spaceId) {
        await assertSpaceAccess(ctx, spaceId, "viewer");
      }

      const rows = await db
        .select({ node: schema.nodes })
        .from(schema.nodes)
        .innerJoin(
          schema.spaceMembers,
          and(
            eq(schema.spaceMembers.spaceId, schema.nodes.spaceId),
            eq(schema.spaceMembers.userId, ctx.userId),
          ),
        )
        .where(
          spaceId
            ? and(
                eq(schema.nodes.spaceId, spaceId),
                isNotNull(schema.nodes.deletedAt),
              )
            : isNotNull(schema.nodes.deletedAt),
        )
        .orderBy(desc(schema.nodes.deletedAt));

      const visible = rows.filter((r) => canAccessSpace(ctx, r.node.spaceId));
      const userNames = await resolveUserNames(
        visible.flatMap((r) => [r.node.createdBy, r.node.updatedBy]),
      );
      return visible.map((r) => toNodeDetailDto(r.node, false, userNames));
    },

    async listRevisions(
      ctx: AuthContext,
      nodeId: string,
      limitOrOpts: number | ListRevisionsOptions = 20,
    ): Promise<NodeRevisionDto[]> {
      const record = await findAccessibleNode(ctx, nodeId, { minRole: "viewer" });
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const opts: ListRevisionsOptions =
        typeof limitOrOpts === "number" ? { limit: limitOrOpts } : limitOrOpts;
      const safeLimit = Math.min(Math.max(Math.trunc(opts.limit ?? 20), 1), 100);

      const conditions = [eq(schema.nodeRevisions.nodeId, nodeId)];
      if (opts.beforeVersion !== undefined && Number.isFinite(opts.beforeVersion)) {
        conditions.push(lt(schema.nodeRevisions.version, Math.trunc(opts.beforeVersion)));
      }
      if (opts.pinnedOnly) {
        conditions.push(eq(schema.nodeRevisions.isPinned, true));
      }

      const rows = await db
        .select({
          revision: schema.nodeRevisions,
          storedBytes: schema.revisionBlobs.storedBytes,
          encoding: schema.revisionBlobs.encoding,
        })
        .from(schema.nodeRevisions)
        .leftJoin(
          schema.revisionBlobs,
          eq(schema.nodeRevisions.contentSha256, schema.revisionBlobs.sha256),
        )
        .where(and(...conditions))
        .orderBy(desc(schema.nodeRevisions.version))
        .limit(safeLimit);

      const userNames = await resolveUserNames(rows.map((r) => r.revision.actorId));
      return rows.map((entry) =>
        toNodeRevisionDto(entry.revision, userNames, {
          storedBytes: entry.storedBytes ?? undefined,
          encoding: entry.encoding ?? undefined,
        }),
      );
    },

    async getRevision(
      ctx: AuthContext,
      nodeId: string,
      revisionIdOrVersion: string | number,
    ): Promise<NodeRevisionDetailDto | null> {
      const record = await findAccessibleNode(ctx, nodeId, { minRole: "viewer" });
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const whereClause =
        typeof revisionIdOrVersion === "number"
          ? and(
              eq(schema.nodeRevisions.nodeId, nodeId),
              eq(schema.nodeRevisions.version, revisionIdOrVersion),
            )
          : and(
              eq(schema.nodeRevisions.nodeId, nodeId),
              eq(schema.nodeRevisions.id, revisionIdOrVersion),
            );

      const rows = await db
        .select({
          revision: schema.nodeRevisions,
          storedBytes: schema.revisionBlobs.storedBytes,
          encoding: schema.revisionBlobs.encoding,
        })
        .from(schema.nodeRevisions)
        .leftJoin(
          schema.revisionBlobs,
          eq(schema.nodeRevisions.contentSha256, schema.revisionBlobs.sha256),
        )
        .where(whereClause)
        .limit(1);

      const entry = rows[0];
      if (!entry) return null;
      const content = await revisionBlobs.resolveBlobContent(entry.revision.contentSha256);
      if (content === null) {
        return null;
      }
      const userNames = await resolveUserNames([entry.revision.actorId]);
      return toNodeRevisionDetailDto(entry.revision, content, userNames, {
        storedBytes: entry.storedBytes ?? undefined,
        encoding: entry.encoding ?? undefined,
      });
    },

    async updateRevision(
      ctx: AuthContext,
      nodeId: string,
      revisionIdOrVersion: string | number,
      input: UpdateNodeRevisionInput,
    ): Promise<NodeRevisionDto> {
      const record = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const whereClause =
        typeof revisionIdOrVersion === "number"
          ? and(
              eq(schema.nodeRevisions.nodeId, nodeId),
              eq(schema.nodeRevisions.version, revisionIdOrVersion),
            )
          : and(
              eq(schema.nodeRevisions.nodeId, nodeId),
              eq(schema.nodeRevisions.id, revisionIdOrVersion),
            );

      const existingRows = await db
        .select()
        .from(schema.nodeRevisions)
        .where(whereClause)
        .limit(1);
      const existing = existingRows[0];
      if (!existing) {
        throw new NotFoundError("Revision not found");
      }

      const nextIsPinned =
        input.isPinned !== undefined ? input.isPinned : Boolean(existing.isPinned);
      const nextPinLabel =
        input.pinLabel !== undefined
          ? input.pinLabel && input.pinLabel.trim().length > 0
            ? input.pinLabel.trim()
            : null
          : nextIsPinned
            ? (existing.pinLabel ?? null)
            : null;

      const updatedRows = await db
        .update(schema.nodeRevisions)
        .set({
          isPinned: nextIsPinned,
          pinLabel: nextPinLabel,
        })
        .where(eq(schema.nodeRevisions.id, existing.id))
        .returning();

      const updated = updatedRows[0] ?? existing;
      const blobRows = await db
        .select({
          storedBytes: schema.revisionBlobs.storedBytes,
          encoding: schema.revisionBlobs.encoding,
        })
        .from(schema.revisionBlobs)
        .where(eq(schema.revisionBlobs.sha256, updated.contentSha256))
        .limit(1);
      const userNames = await resolveUserNames([updated.actorId]);
      return toNodeRevisionDto(updated, userNames, {
        storedBytes: blobRows[0]?.storedBytes,
        encoding: blobRows[0]?.encoding,
      });
    },

    async getRevisionStats(
      ctx: AuthContext,
      nodeId: string,
    ): Promise<NodeRevisionStatsDto> {
      const record = await findAccessibleNode(ctx, nodeId, { minRole: "viewer" });
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const rows = await db
        .select({
          revision: schema.nodeRevisions,
          rawBytes: schema.revisionBlobs.rawBytes,
          storedBytes: schema.revisionBlobs.storedBytes,
          encoding: schema.revisionBlobs.encoding,
        })
        .from(schema.nodeRevisions)
        .leftJoin(
          schema.revisionBlobs,
          eq(schema.nodeRevisions.contentSha256, schema.revisionBlobs.sha256),
        )
        .where(eq(schema.nodeRevisions.nodeId, nodeId))
        .orderBy(desc(schema.nodeRevisions.version));

      const userNames = await resolveUserNames(rows.map((r) => r.revision.actorId));

      let totalEdits = 0;
      let pinnedCount = 0;
      const seenBlobs = new Map<
        string,
        { rawBytes: number; storedBytes: number; encoding: string }
      >();
      const contributorMap = new Map<
        string,
        {
          actorId: string;
          actorType: "human" | "agent";
          actorName: string;
          tokenName: string | null;
          revisionCount: number;
          editCount: number;
          lastEditedAt: string;
        }
      >();
      const dailyMap = new Map<string, { revisions: number; edits: number }>();

      for (const entry of rows) {
        const rev = entry.revision;
        const edits = rev.editCount ?? 1;
        totalEdits += edits;
        if (rev.isPinned) pinnedCount += 1;

        if (!seenBlobs.has(rev.contentSha256)) {
          seenBlobs.set(rev.contentSha256, {
            rawBytes: entry.rawBytes ?? rev.contentBytes ?? 0,
            storedBytes: entry.storedBytes ?? rev.contentBytes ?? 0,
            encoding: entry.encoding ?? "utf8",
          });
        }

        const actorKey = `${rev.actorType}:${rev.actorId}:${rev.tokenName ?? ""}`;
        const actorName =
          rev.actorType === "agent" && rev.tokenName
            ? rev.tokenName
            : (userNames.get(rev.actorId) ?? rev.actorId);
        const ts = rev.updatedAt || rev.createdAt;
        const existingContrib = contributorMap.get(actorKey);
        if (existingContrib) {
          existingContrib.revisionCount += 1;
          existingContrib.editCount += edits;
          if (ts > existingContrib.lastEditedAt) {
            existingContrib.lastEditedAt = ts;
          }
        } else {
          contributorMap.set(actorKey, {
            actorId: rev.actorId,
            actorType: rev.actorType,
            actorName,
            tokenName: rev.tokenName ?? null,
            revisionCount: 1,
            editCount: edits,
            lastEditedAt: ts,
          });
        }

        const dayKey = ts.slice(0, 10);
        if (dayKey.length === 10) {
          const day = dailyMap.get(dayKey) ?? { revisions: 0, edits: 0 };
          day.revisions += 1;
          day.edits += edits;
          dailyMap.set(dayKey, day);
        }
      }

      let totalRawBytes = 0;
      let totalStoredBytes = 0;
      let deltaBlobCount = 0;
      for (const blob of seenBlobs.values()) {
        totalRawBytes += blob.rawBytes;
        totalStoredBytes += blob.storedBytes;
        if (blob.encoding === "zstd_delta") {
          deltaBlobCount += 1;
        }
      }

      // Build last 14 days activity series (UTC dates)
      const dailyActivity: Array<{ date: string; revisions: number; edits: number }> = [];
      const today = new Date();
      for (let i = 13; i >= 0; i--) {
        const d = new Date(
          Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i),
        );
        const key = d.toISOString().slice(0, 10);
        const bucket = dailyMap.get(key);
        dailyActivity.push({
          date: key,
          revisions: bucket?.revisions ?? 0,
          edits: bucket?.edits ?? 0,
        });
      }

      const contributors = [...contributorMap.values()].sort(
        (a, b) => b.editCount - a.editCount || b.lastEditedAt.localeCompare(a.lastEditedAt),
      );

      return {
        nodeId,
        totalRevisions: rows.length,
        totalEdits,
        pinnedCount,
        uniqueBlobCount: seenBlobs.size,
        deltaBlobCount,
        totalRawBytes,
        totalStoredBytes,
        contributors,
        dailyActivity,
      };
    },

    async restoreRevision(
      ctx: AuthContext,
      nodeId: string,
      revisionIdOrVersion: string | number,
    ): Promise<NodeDetailDto> {
      const initialRecord = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
      if (!initialRecord) {
        throw new NotFoundError("Node not found");
      }

      const target = await this.getRevision(ctx, nodeId, revisionIdOrVersion);
      if (!target) {
        throw new NotFoundError("Revision not found");
      }

      const updated = await runSerializedDocWrite(nodeId, initialRecord.node.type, async () => {
        const record = await findAccessibleNode(ctx, nodeId, { minRole: "editor" });
        if (!record) {
          throw new NotFoundError("Node not found");
        }
        const node = await syncUnprojectedCollabContent(record.node);
        assertNodeUnlocked(ctx, node);

        await ensureBaselineRevision(node);

        const nextVersion = node.version + 1;
        const now = new Date().toISOString();
        return commitExternalNodeUpdate(
          node,
          {
            title: target.title,
            content: target.content,
            version: nextVersion,
            ...(node.type === "doc"
              ? {
                  collabGeneration: node.collabGeneration + 1,
                  collabProjectedSeq: 0,
                }
              : {}),
            updatedBy: ctx.userId,
            updatedAt: now,
            updatedActorType: ctx.actorType,
            updatedTokenName: ctx.tokenName ?? null,
          },
          and(
            eq(schema.nodes.id, nodeId),
            eq(schema.nodes.version, node.version),
            isNull(schema.nodes.deletedAt),
          ),
        );
      });

      await recordRevision(updated, ctx, `restored from v${target.version}`);

      await search.indexNode({
        id: updated.id,
        spaceId: updated.spaceId,
        type: updated.type,
        title: updated.title,
        content: updated.content,
        properties: parseProperties(updated.propertiesJson),
      });

      await media.syncRefsForNode(updated.id, updated.content);
      if (updated.type === "doc" && onDocUpdated) {
        await onDocUpdated(updated.id, updated.content);
      }
      await notifyExternalContentOverride(updated, ctx);

      realtime.publish({
        type: "node.updated",
        spaceId: updated.spaceId,
        nodeId: updated.id,
        version: updated.version,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
        source: ctx.actorType === "agent" ? "mcp" : "api",
      });

      const [childrenExist, userNames] = await Promise.all([
        hasActiveChildren(updated.id),
        resolveUserNames([updated.createdBy, updated.updatedBy]),
      ]);
      return toNodeDetailDto(updated, childrenExist, userNames);
    },
  };
}

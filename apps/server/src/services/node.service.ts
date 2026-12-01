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
  type NodeSummaryDto,
  type NodeTreeItemDto,
  type PatchDocInput,
  rankAfter,
  TextEditError,
  type UpdateNodeInput,
} from "@merak/shared";
import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { MerakDb } from "../auth/index.js";
import {
  canAccessSpace,
  canViewSpace,
  requireSpaceAccess,
  requireWritePermission,
} from "../auth/middleware.js";
import * as schema from "../db/schema.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
} from "./errors.js";
import { decodeRevisionBlob, encodeRevisionBlob } from "./revision-store.js";
import type {
  ApplyTextEditsInput,
  AuthContext,
  MediaService,
  NodeService,
  RealtimeBroadcaster,
  SearchService,
} from "./types.js";

type NodeRow = typeof schema.nodes.$inferSelect;
type NodeRevisionRow = typeof schema.nodeRevisions.$inferSelect;
type SpaceRow = typeof schema.spaces.$inferSelect;

const HUMAN_COALESCE_WINDOW_MS = 5 * 60 * 1000;

function toNodeRevisionDto(
  row: NodeRevisionRow,
  userNames?: Map<string, string>,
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
    editCount: row.editCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toNodeRevisionDetailDto(
  row: NodeRevisionRow,
  content: string,
  userNames?: Map<string, string>,
): NodeRevisionDetailDto {
  return {
    ...toNodeRevisionDto(row, userNames),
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
  onDocUpdated?: (nodeId: string, content: string) => Promise<void>;
}

export function createNodeService(deps: NodeServiceDeps): NodeService {
  const { db, search, media, realtime, onDocUpdated } = deps;

  async function storeRevisionBlob(content: string) {
    const encoded = encodeRevisionBlob(content);
    await db
      .insert(schema.revisionBlobs)
      .values({
        sha256: encoded.sha256,
        encoding: encoded.encoding,
        rawBytes: encoded.rawBytes,
        storedBytes: encoded.storedBytes,
        data: encoded.data,
        createdAt: new Date().toISOString(),
      })
      .onConflictDoNothing({
        target: schema.revisionBlobs.sha256,
      });
    return encoded;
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
    const blob = await storeRevisionBlob(row.content);

    if (opts?.coalesce && actor.actorType === "human" && summary === "update") {
      const latestRows = await db
        .select()
        .from(schema.nodeRevisions)
        .where(eq(schema.nodeRevisions.nodeId, row.id))
        .orderBy(desc(schema.nodeRevisions.version))
        .limit(1);

      const latest = latestRows[0];
      if (
        latest &&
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
          if (latest.contentSha256 === blob.sha256 && latest.title === row.title) {
            return;
          }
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

  async function assertSpaceInOrg(
    ctx: AuthContext,
    spaceId: string,
  ): Promise<SpaceRow> {
    const rows = await db
      .select()
      .from(schema.spaces)
      .where(
        and(eq(schema.spaces.id, spaceId), eq(schema.spaces.orgId, ctx.orgId)),
      )
      .limit(1);

    const space = rows[0];
    if (!space || !canViewSpace(ctx, space)) {
      throw new NotFoundError("Project not found");
    }
    requireSpaceAccess(ctx, space.id);
    return space;
  }

  async function findNodeInOrg(
    ctx: AuthContext,
    nodeId: string,
    opts?: { includeDeleted?: boolean },
  ): Promise<{ node: NodeRow; space: SpaceRow } | null> {
    const rows = await db
      .select({
        node: schema.nodes,
        space: schema.spaces,
      })
      .from(schema.nodes)
      .innerJoin(schema.spaces, eq(schema.nodes.spaceId, schema.spaces.id))
      .where(
        and(eq(schema.nodes.id, nodeId), eq(schema.spaces.orgId, ctx.orgId)),
      )
      .limit(1);

    const record = rows[0];
    if (!record || !canViewSpace(ctx, record.space)) return null;
    if (!opts?.includeDeleted && record.node.deletedAt !== null) {
      return null;
    }

    requireSpaceAccess(ctx, record.space.id);
    return record;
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
      await assertSpaceInOrg(ctx, spaceId);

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
      const record = await findNodeInOrg(ctx, nodeId);
      if (!record) return null;
      const [childrenExist, userNames] = await Promise.all([
        hasActiveChildren(nodeId),
        resolveUserNames([record.node.createdBy, record.node.updatedBy]),
      ]);
      return toNodeDetailDto(record.node, childrenExist, userNames);
    },

    async createNode(
      ctx: AuthContext,
      input: CreateNodeInput,
    ): Promise<NodeDetailDto> {
      requireWritePermission(ctx);
      const space = await assertSpaceInOrg(ctx, input.spaceId);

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
        orgId: ctx.orgId,
        type: row.type,
        title: row.title,
        content: row.content,
        properties,
      });

      await media.syncRefsForNode(row.id, row.content);

      realtime.publish({
        type: "node.created",
        orgId: ctx.orgId,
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
      requireWritePermission(ctx);
      const record = await findNodeInOrg(ctx, nodeId);
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const { node } = record;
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

      let nextProperties = parseProperties(node.propertiesJson);
      if (input.properties !== undefined) {
        nextProperties = input.properties;
      }
      if (hasPropertiesPatch) {
        nextProperties = applyPropertiesPatch(nextProperties, input.propertiesPatch!);
      }

      const nextVersion = hasStrictEdit ? node.version + 1 : node.version;
      const now = new Date().toISOString();

      const whereClause = hasStrictEdit
        ? and(
            eq(schema.nodes.id, nodeId),
            eq(schema.nodes.version, node.version),
            isNull(schema.nodes.deletedAt),
          )
        : and(eq(schema.nodes.id, nodeId), isNull(schema.nodes.deletedAt));

      const updatedRows = await db
        .update(schema.nodes)
        .set({
          title: nextTitle,
          icon: nextIcon,
          content: nextContent,
          isLocked: nextIsLocked,
          appearanceJson: JSON.stringify(nextAppearance),
          propertiesJson: JSON.stringify(nextProperties),
          version: nextVersion,
          ...(hasSemanticEdit
            ? {
                updatedBy: ctx.userId,
                updatedAt: now,
                updatedActorType: ctx.actorType,
                updatedTokenName: ctx.tokenName ?? null,
              }
            : {}),
        })
        .where(whereClause)
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        throw new ConflictError("Concurrent update conflict");
      }

      if (hasContentEdit) {
        await recordRevision(updated, ctx, "update", { coalesce: true });
      }

      if (hasContentEdit || input.properties !== undefined || hasPropertiesPatch) {
        await search.indexNode({
          id: updated.id,
          spaceId: updated.spaceId,
          orgId: ctx.orgId,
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
      }

      realtime.publish({
        type: "node.updated",
        orgId: ctx.orgId,
        spaceId: updated.spaceId,
        nodeId: updated.id,
        version: updated.version,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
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
      requireWritePermission(ctx);
      const record = await findNodeInOrg(ctx, nodeId);
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const { node } = record;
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

      const updatedRows = await db
        .update(schema.nodes)
        .set({
          content: nextContent,
          version: nextVersion,
          updatedBy: ctx.userId,
          updatedAt: now,
          updatedActorType: ctx.actorType,
          updatedTokenName: ctx.tokenName ?? null,
        })
        .where(
          and(
            eq(schema.nodes.id, nodeId),
            eq(schema.nodes.version, node.version),
            isNull(schema.nodes.deletedAt),
          ),
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        throw new ConflictError("Concurrent update conflict");
      }

      await recordRevision(updated, ctx, "patch");

      await search.indexNode({
        id: updated.id,
        spaceId: updated.spaceId,
        orgId: ctx.orgId,
        type: updated.type,
        title: updated.title,
        content: updated.content,
        properties: parseProperties(updated.propertiesJson),
      });

      await media.syncRefsForNode(updated.id, updated.content);
      if (updated.type === "doc" && onDocUpdated) {
        await onDocUpdated(updated.id, updated.content);
      }

      realtime.publish({
        type: "node.updated",
        orgId: ctx.orgId,
        spaceId: updated.spaceId,
        nodeId: updated.id,
        version: updated.version,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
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
      requireWritePermission(ctx);
      const record = await findNodeInOrg(ctx, nodeId);
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const { node } = record;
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

      const updatedRows = await db
        .update(schema.nodes)
        .set({
          title: nextTitle,
          icon: nextIcon,
          content: nextContent,
          version: nextVersion,
          updatedBy: ctx.userId,
          updatedAt: now,
          updatedActorType: ctx.actorType,
          updatedTokenName: ctx.tokenName ?? null,
        })
        .where(
          and(
            eq(schema.nodes.id, nodeId),
            eq(schema.nodes.version, node.version),
            isNull(schema.nodes.deletedAt),
          ),
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        throw new ConflictError("Concurrent update conflict");
      }

      await recordRevision(updated, ctx, input.summary ?? `batch edit (${input.edits.length} ops)`);

      await search.indexNode({
        id: updated.id,
        spaceId: updated.spaceId,
        orgId: ctx.orgId,
        type: updated.type,
        title: updated.title,
        content: updated.content,
        properties: parseProperties(updated.propertiesJson),
      });

      await media.syncRefsForNode(updated.id, updated.content);
      if (updated.type === "doc" && onDocUpdated) {
        await onDocUpdated(updated.id, updated.content);
      }

      realtime.publish({
        type: "node.updated",
        orgId: ctx.orgId,
        spaceId: updated.spaceId,
        nodeId: updated.id,
        version: updated.version,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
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
      requireWritePermission(ctx);
      const record = await findNodeInOrg(ctx, nodeId);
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
        orgId: ctx.orgId,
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
      requireWritePermission(ctx);
      const record = await findNodeInOrg(ctx, nodeId);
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
        await search.removeNode(id);
        await media.syncRefsForNode(id, "");
      }

      realtime.publish({
        type: "node.deleted",
        orgId: ctx.orgId,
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
      requireWritePermission(ctx);
      const record = await findNodeInOrg(ctx, nodeId, { includeDeleted: true });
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
          orgId: ctx.orgId,
          type: item.type,
          title: item.title,
          content: item.content,
          properties: parseProperties(item.propertiesJson),
        });
        await media.syncRefsForNode(item.id, item.content);
      }

      realtime.publish({
        type: "node.created",
        orgId: ctx.orgId,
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
        await assertSpaceInOrg(ctx, spaceId);
      }

      const rows = await db
        .select({ node: schema.nodes, space: schema.spaces })
        .from(schema.nodes)
        .innerJoin(schema.spaces, eq(schema.nodes.spaceId, schema.spaces.id))
        .where(
          spaceId
            ? and(
                eq(schema.spaces.orgId, ctx.orgId),
                eq(schema.nodes.spaceId, spaceId),
                isNotNull(schema.nodes.deletedAt),
              )
            : and(
                eq(schema.spaces.orgId, ctx.orgId),
                isNotNull(schema.nodes.deletedAt),
              ),
        )
        .orderBy(desc(schema.nodes.deletedAt));

      const visible = rows.filter(
        (r) => canAccessSpace(ctx, r.node.spaceId) && canViewSpace(ctx, r.space),
      );
      const userNames = await resolveUserNames(
        visible.flatMap((r) => [r.node.createdBy, r.node.updatedBy]),
      );
      return visible.map((r) => toNodeDetailDto(r.node, false, userNames));
    },

    async listRevisions(
      ctx: AuthContext,
      nodeId: string,
      limit = 20,
    ): Promise<NodeRevisionDto[]> {
      const record = await findNodeInOrg(ctx, nodeId);
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
      const rows = await db
        .select()
        .from(schema.nodeRevisions)
        .where(eq(schema.nodeRevisions.nodeId, nodeId))
        .orderBy(desc(schema.nodeRevisions.version))
        .limit(safeLimit);

      const userNames = await resolveUserNames(rows.map((r) => r.actorId));
      return rows.map((row) => toNodeRevisionDto(row, userNames));
    },

    async getRevision(
      ctx: AuthContext,
      nodeId: string,
      revisionIdOrVersion: string | number,
    ): Promise<NodeRevisionDetailDto | null> {
      const record = await findNodeInOrg(ctx, nodeId);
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
          encoding: schema.revisionBlobs.encoding,
          data: schema.revisionBlobs.data,
        })
        .from(schema.nodeRevisions)
        .innerJoin(
          schema.revisionBlobs,
          eq(schema.nodeRevisions.contentSha256, schema.revisionBlobs.sha256),
        )
        .where(whereClause)
        .limit(1);

      const entry = rows[0];
      if (!entry) return null;
      const content = decodeRevisionBlob({
        encoding: entry.encoding,
        data: entry.data,
      });
      const userNames = await resolveUserNames([entry.revision.actorId]);
      return toNodeRevisionDetailDto(entry.revision, content, userNames);
    },

    async restoreRevision(
      ctx: AuthContext,
      nodeId: string,
      revisionIdOrVersion: string | number,
    ): Promise<NodeDetailDto> {
      requireWritePermission(ctx);
      const record = await findNodeInOrg(ctx, nodeId);
      if (!record) {
        throw new NotFoundError("Node not found");
      }

      const { node } = record;
      assertNodeUnlocked(ctx, node);

      const target = await this.getRevision(ctx, nodeId, revisionIdOrVersion);
      if (!target) {
        throw new NotFoundError("Revision not found");
      }

      await ensureBaselineRevision(node);

      const nextVersion = node.version + 1;
      const now = new Date().toISOString();
      const updatedRows = await db
        .update(schema.nodes)
        .set({
          title: target.title,
          content: target.content,
          version: nextVersion,
          updatedBy: ctx.userId,
          updatedAt: now,
          updatedActorType: ctx.actorType,
          updatedTokenName: ctx.tokenName ?? null,
        })
        .where(
          and(
            eq(schema.nodes.id, nodeId),
            eq(schema.nodes.version, node.version),
            isNull(schema.nodes.deletedAt),
          ),
        )
        .returning();

      const updated = updatedRows[0];
      if (!updated) {
        throw new ConflictError("Concurrent update conflict");
      }

      await recordRevision(updated, ctx, `restored from v${target.version}`);

      await search.indexNode({
        id: updated.id,
        spaceId: updated.spaceId,
        orgId: ctx.orgId,
        type: updated.type,
        title: updated.title,
        content: updated.content,
        properties: parseProperties(updated.propertiesJson),
      });

      await media.syncRefsForNode(updated.id, updated.content);
      if (updated.type === "doc" && onDocUpdated) {
        await onDocUpdated(updated.id, updated.content);
      }

      realtime.publish({
        type: "node.updated",
        orgId: ctx.orgId,
        spaceId: updated.spaceId,
        nodeId: updated.id,
        version: updated.version,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
      });

      const [childrenExist, userNames] = await Promise.all([
        hasActiveChildren(updated.id),
        resolveUserNames([updated.createdBy, updated.updatedBy]),
      ]);
      return toNodeDetailDto(updated, childrenExist, userNames);
    },
  };
}

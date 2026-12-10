import crypto from "node:crypto";
import {
  API_ROUTES,
  extractMediaIdsFromContent,
  type MediaDto,
  type MediaOrphanCleanupResultDto,
  type MediaWithRefsDto,
  type PaginatedMediaResponseDto,
  type SpaceMemberRole,
} from "@merak/shared";
import { and, desc, eq, inArray, isNull, notExists, or, type SQL, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { MerakDb } from "../auth/index.js";
import {
  assertSpaceRole,
  canAccessSpace,
  getSpaceMembership,
  getSpaceMemberUserIds,
  hasMinSpaceRole,
  requireWritePermission,
} from "../auth/middleware.js";
import * as schema from "../db/schema.js";
import { env } from "../env.js";
import { detectImageDimensions } from "../media/image-dimensions.js";
import {
  buildStorageKey,
  computeSha256,
  createConfiguredMediaStorage,
  createLocalMediaStorage,
  type MediaStorage,
} from "../media/storage.js";
import {
  buildThumbnailEtag,
  buildThumbnailStorageKey,
  GALLERY_THUMB_WIDTH,
  generateWebpThumbnail,
  shouldGenerateThumbnail,
} from "../media/thumbnails.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "./errors.js";
import type {
  AuthContext,
  ConsumeUploadTicketResult,
  CreateUploadTicketInput,
  ListMediaPageInput,
  MediaReadPayload,
  MediaService,
  RealtimeBroadcaster,
  UploadMediaInput,
  UploadTicketResult,
} from "./types.js";

type MediaRow = typeof schema.media.$inferSelect;

function toMediaDto(row: MediaRow): MediaDto {
  return {
    id: row.id,
    spaceId: row.spaceId,
    sha256: row.sha256,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    url: API_ROUTES.mediaById(row.id),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

function extractAllMediaIds(content: string): string[] {
  const ids = new Set<string>(extractMediaIdsFromContent(content));
  // Also collect direct mediaId references from JSON Canvas file nodes if present.
  if (content.includes('"mediaId"')) {
    try {
      const parsed = JSON.parse(content) as {
        nodes?: Array<{ mediaId?: unknown }>;
      };
      if (Array.isArray(parsed.nodes)) {
        for (const node of parsed.nodes) {
          if (typeof node.mediaId === "string" && node.mediaId.trim().length > 0) {
            ids.add(node.mediaId.trim());
          }
        }
      }
    } catch {
      // Not valid JSON; regex extraction above already covers text/HTML/Markdown.
    }
  }
  return [...ids];
}

export interface MediaServiceDeps {
  db: MerakDb;
  mediaDir?: string;
  storage?: MediaStorage;
  realtime: RealtimeBroadcaster;
}

export function buildMediaMarkdown(
  media: Pick<MediaDto, "filename" | "mimeType" | "url">,
  alt?: string,
): string {
  const stem = media.filename.replace(/\.[^.]+$/, "");
  const rawLabel = alt?.trim() || stem || media.filename;
  const label = rawLabel.replace(/[\[\]]/g, "\\$&");
  return media.mimeType.startsWith("image/")
    ? `![${label}](${media.url})`
    : `[${label}](${media.url})`;
}

const DEFAULT_TICKET_MAX_BYTES = 10 * 1024 * 1024;
const TICKET_TTL_MS = 5 * 60 * 1000;
const UPLOAD_TICKET_PREFIX = "tkt_";
const DEFAULT_MEDIA_PAGE_SIZE = 24;
const MAX_MEDIA_PAGE_SIZE = 100;
const ORPHAN_DELETE_BATCH_SIZE = 200;

type ThumbnailBuildOutcome =
  | { status: "missing" }
  | { status: "thumb"; data: Buffer }
  | { status: "fallback"; data: Buffer };

interface PendingUploadTicket {
  jti: string;
  ctx: AuthContext;
  filename: string;
  mimeType?: string;
  spaceId: string | null;
  maxBytes: number;
  alt?: string;
  ref?: string;
  expiresAtMs: number;
}

function signUploadTicketPayload(encoded: string): string {
  return crypto
    .createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`merak-upload-ticket:${encoded}`)
    .digest("base64url");
}

function encodeUploadTicket(payload: PendingUploadTicket): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signUploadTicketPayload(encoded);
  return `${UPLOAD_TICKET_PREFIX}${encoded}.${sig}`;
}

function decodeUploadTicket(rawTicket: string): PendingUploadTicket | null {
  if (!rawTicket.startsWith(UPLOAD_TICKET_PREFIX)) return null;
  const body = rawTicket.slice(UPLOAD_TICKET_PREFIX.length);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0) return null;

  const encoded = body.slice(0, dotIdx);
  const sig = body.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = signUploadTicketPayload(encoded);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as Partial<PendingUploadTicket>;
    if (
      typeof parsed.jti !== "string" ||
      !parsed.ctx ||
      typeof parsed.ctx.userId !== "string" ||
      typeof parsed.filename !== "string" ||
      typeof parsed.maxBytes !== "number" ||
      typeof parsed.expiresAtMs !== "number"
    ) {
      return null;
    }
    if (parsed.expiresAtMs <= Date.now()) {
      return null;
    }
    return parsed as PendingUploadTicket;
  } catch {
    return null;
  }
}

export function createMediaService(deps: MediaServiceDeps): MediaService {
  const { db, realtime } = deps;
  const storage: MediaStorage =
    deps.storage ??
    (deps.mediaDir ? createLocalMediaStorage(deps.mediaDir) : createConfiguredMediaStorage());

  const consumedTicketIds = new Map<string, number>();
  const inFlightThumbs = new Map<string, Promise<ThumbnailBuildOutcome>>();

  const orphanCondition = notExists(
    db
      .select({ one: sql`1` })
      .from(schema.mediaRefs)
      .where(eq(schema.mediaRefs.mediaId, schema.media.id)),
  );

  function pruneExpiredConsumedTickets(nowMs = Date.now()): void {
    for (const [jti, expiresAtMs] of consumedTicketIds.entries()) {
      if (expiresAtMs <= nowMs) {
        consumedTicketIds.delete(jti);
      }
    }
  }

  async function listAccessibleSpaceIds(ctx: AuthContext): Promise<string[]> {
    const memberships = await db
      .select({ spaceId: schema.spaceMembers.spaceId })
      .from(schema.spaceMembers)
      .where(eq(schema.spaceMembers.userId, ctx.userId));
    return memberships
      .map((m) => m.spaceId)
      .filter((spaceId) => canAccessSpace(ctx, spaceId));
  }

  async function listWritableSpaceIds(ctx: AuthContext): Promise<string[]> {
    const memberships = await db
      .select({
        spaceId: schema.spaceMembers.spaceId,
        role: schema.spaceMembers.role,
      })
      .from(schema.spaceMembers)
      .where(eq(schema.spaceMembers.userId, ctx.userId));
    return memberships
      .filter(
        (m) =>
          hasMinSpaceRole(m.role as SpaceMemberRole, "editor") &&
          canAccessSpace(ctx, m.spaceId),
      )
      .map((m) => m.spaceId);
  }

  async function buildReadScopeCondition(
    ctx: AuthContext,
    spaceId?: string | null,
  ): Promise<SQL> {
    if (spaceId) {
      await assertSpaceRole(db, ctx, spaceId, "viewer");
      return eq(schema.media.spaceId, spaceId);
    }

    const accessibleSpaceIds = await listAccessibleSpaceIds(ctx);
    const personalFilter = and(
      isNull(schema.media.spaceId),
      eq(schema.media.createdBy, ctx.userId),
    )!;
    return accessibleSpaceIds.length > 0
      ? or(inArray(schema.media.spaceId, accessibleSpaceIds), personalFilter)!
      : personalFilter;
  }

  async function buildWritableScopeCondition(
    ctx: AuthContext,
    spaceId?: string | null,
  ): Promise<SQL> {
    if (spaceId) {
      await assertSpaceRole(db, ctx, spaceId, "editor");
      return eq(schema.media.spaceId, spaceId);
    }

    requireWritePermission(ctx);
    const writableSpaceIds = await listWritableSpaceIds(ctx);
    const personalFilter = and(
      isNull(schema.media.spaceId),
      eq(schema.media.createdBy, ctx.userId),
    )!;
    return writableSpaceIds.length > 0
      ? or(inArray(schema.media.spaceId, writableSpaceIds), personalFilter)!
      : personalFilter;
  }

  async function countMedia(whereClause: SQL): Promise<number> {
    const rows = await db
      .select({ total: sql<number>`count(*)` })
      .from(schema.media)
      .where(whereClause);
    return Number(rows[0]?.total ?? 0);
  }

  async function getAccessibleMediaRow(
    ctx: AuthContext,
    mediaId: string,
  ): Promise<MediaRow | null> {
    const rows = await db
      .select()
      .from(schema.media)
      .where(eq(schema.media.id, mediaId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;

    if (row.spaceId) {
      const role = await getSpaceMembership(db, ctx.userId, row.spaceId);
      if (!role) return null;
      if (!canAccessSpace(ctx, row.spaceId)) {
        throw new ForbiddenError("Token does not have access to this space");
      }
    } else if (row.createdBy !== ctx.userId) {
      return null;
    }

    return row;
  }

  async function deleteStorageIfUnreferenced(storageKey: string): Promise<void> {
    const remaining = await db
      .select({ id: schema.media.id })
      .from(schema.media)
      .where(eq(schema.media.storageKey, storageKey))
      .limit(1);

    if (remaining.length === 0) {
      await storage.delete(storageKey);
      await storage.delete(buildThumbnailStorageKey(storageKey)).catch(() => {});
    }
  }

  async function hydrateWithRefs(rows: MediaRow[]): Promise<MediaWithRefsDto[]> {
    if (rows.length === 0) return [];
    const mediaIds = rows.map((r) => r.id);
    const refs = await db
      .select({
        mediaId: schema.mediaRefs.mediaId,
        nodeId: schema.mediaRefs.nodeId,
      })
      .from(schema.mediaRefs)
      .where(inArray(schema.mediaRefs.mediaId, mediaIds));

    const refMap = new Map<string, string[]>();
    for (const ref of refs) {
      let list = refMap.get(ref.mediaId);
      if (!list) {
        list = [];
        refMap.set(ref.mediaId, list);
      }
      list.push(ref.nodeId);
    }

    return rows.map((row) => {
      const refNodeIds = refMap.get(row.id) ?? [];
      return {
        ...toMediaDto(row),
        refNodeIds,
        refCount: refNodeIds.length,
      };
    });
  }

  return {
    async uploadMedia(
      ctx: AuthContext,
      input: UploadMediaInput,
    ): Promise<MediaDto> {
      const spaceId = input.spaceId ?? null;
      if (spaceId !== null) {
        await assertSpaceRole(db, ctx, spaceId, "editor");
      } else {
        requireWritePermission(ctx);
      }

      const sha256 = computeSha256(input.data);
      const existingRows = await db
        .select()
        .from(schema.media)
        .where(
          spaceId !== null
            ? and(eq(schema.media.spaceId, spaceId), eq(schema.media.sha256, sha256))
            : and(
                isNull(schema.media.spaceId),
                eq(schema.media.createdBy, ctx.userId),
                eq(schema.media.sha256, sha256),
              ),
        )
        .limit(1);

      const existing = existingRows[0];
      if (existing) {
        const exists = await storage.exists(existing.storageKey);
        if (!exists) {
          await storage.write(existing.storageKey, input.data, {
            contentType: existing.mimeType,
          });
        }
        return toMediaDto(existing);
      }

      const detectedDims =
        input.width == null || input.height == null
          ? detectImageDimensions(input.data, input.mimeType)
          : null;
      const finalWidth = input.width ?? detectedDims?.width ?? null;
      const finalHeight = input.height ?? detectedDims?.height ?? null;

      const id = `med_${nanoid(16)}`;
      const storageKey = buildStorageKey(spaceId ?? ctx.userId, sha256);
      await storage.write(storageKey, input.data, {
        contentType: input.mimeType,
      });

      const now = new Date().toISOString();
      const row: MediaRow = {
        id,
        spaceId,
        sha256,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: input.data.byteLength,
        width: finalWidth,
        height: finalHeight,
        storageKey,
        createdBy: ctx.userId,
        createdAt: now,
      };

      await db.insert(schema.media).values(row);

      const targetUserIds =
        spaceId !== null ? await getSpaceMemberUserIds(db, spaceId) : [ctx.userId];
      realtime.publish(
        {
          type: "media.created",
          spaceId,
          mediaId: id,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds },
      );

      return toMediaDto(row);
    },

    async createUploadTicket(
      ctx: AuthContext,
      input: CreateUploadTicketInput,
    ): Promise<UploadTicketResult> {
      pruneExpiredConsumedTickets();

      const spaceId = input.spaceId ?? null;
      if (spaceId !== null) {
        await assertSpaceRole(db, ctx, spaceId, "editor");
      } else {
        requireWritePermission(ctx);
      }

      const maxBytes = Math.min(
        Math.max(1024, Math.trunc(input.maxBytes ?? DEFAULT_TICKET_MAX_BYTES)),
        25 * 1024 * 1024,
      );
      const expiresAtMs = Date.now() + TICKET_TTL_MS;
      const ticket = encodeUploadTicket({
        jti: nanoid(16),
        ctx,
        filename: input.filename,
        mimeType: input.mimeType,
        spaceId,
        maxBytes,
        alt: input.alt?.trim() || undefined,
        ref: input.ref?.trim() || undefined,
        expiresAtMs,
      });

      return {
        ticket,
        expiresAt: new Date(expiresAtMs).toISOString(),
        maxBytes,
      };
    },

    async consumeUploadTicket(
      ticket: string,
      payload: { data: Buffer; filename?: string; mimeType?: string },
    ): Promise<ConsumeUploadTicketResult> {
      pruneExpiredConsumedTickets();
      const entry = decodeUploadTicket(ticket);
      if (!entry || consumedTicketIds.has(entry.jti)) {
        throw new NotFoundError("Upload ticket is invalid or expired");
      }
      if (payload.data.byteLength === 0) {
        throw new BadRequestError("Uploaded payload is empty");
      }
      if (payload.data.byteLength > entry.maxBytes) {
        throw new BadRequestError(
          `Uploaded payload exceeds ticket limit of ${entry.maxBytes} bytes`,
        );
      }

      // Single-use consumption: record replay guard before writing media.
      consumedTicketIds.set(entry.jti, entry.expiresAtMs);

      const uploaded = await this.uploadMedia(entry.ctx, {
        spaceId: entry.spaceId,
        filename: payload.filename?.trim() || entry.filename,
        mimeType:
          payload.mimeType && payload.mimeType !== "application/octet-stream"
            ? payload.mimeType
            : entry.mimeType || payload.mimeType || "application/octet-stream",
        data: payload.data,
      });

      return {
        ...uploaded,
        mediaId: uploaded.id,
        markdown: buildMediaMarkdown(uploaded, entry.alt),
        ...(entry.ref ? { ref: entry.ref } : {}),
      };
    },

    async listMedia(
      ctx: AuthContext,
      spaceId?: string | null,
    ): Promise<MediaWithRefsDto[]> {
      const scopeCondition = await buildReadScopeCondition(ctx, spaceId);
      const rows = await db
        .select()
        .from(schema.media)
        .where(scopeCondition)
        .orderBy(desc(schema.media.createdAt), desc(schema.media.id));
      return hydrateWithRefs(rows);
    },

    async listMediaPage(
      ctx: AuthContext,
      input?: ListMediaPageInput,
    ): Promise<PaginatedMediaResponseDto> {
      const rawPage = input?.page ?? 1;
      const rawPageSize = input?.pageSize ?? DEFAULT_MEDIA_PAGE_SIZE;
      const requestedPage = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1;
      const pageSize = Number.isFinite(rawPageSize)
        ? Math.min(Math.max(1, Math.trunc(rawPageSize)), MAX_MEDIA_PAGE_SIZE)
        : DEFAULT_MEDIA_PAGE_SIZE;
      const orphansOnly = Boolean(input?.orphansOnly);

      const scopeCondition = await buildReadScopeCondition(ctx, input?.spaceId);
      const orphanScopeCondition = and(scopeCondition, orphanCondition)!;
      const listCondition = orphansOnly ? orphanScopeCondition : scopeCondition;

      let total: number;
      let orphanCount: number;
      if (orphansOnly) {
        total = await countMedia(orphanScopeCondition);
        orphanCount = total;
      } else {
        [total, orphanCount] = await Promise.all([
          countMedia(scopeCondition),
          countMedia(orphanScopeCondition),
        ]);
      }

      const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
      const page = totalPages === 0 ? 1 : Math.min(requestedPage, totalPages);

      const rows =
        total === 0
          ? []
          : await db
              .select()
              .from(schema.media)
              .where(listCondition)
              .orderBy(desc(schema.media.createdAt), desc(schema.media.id))
              .limit(pageSize)
              .offset((page - 1) * pageSize);

      const items: MediaWithRefsDto[] = orphansOnly
        ? rows.map((row) => ({
            ...toMediaDto(row),
            refNodeIds: [],
            refCount: 0,
          }))
        : await hydrateWithRefs(rows);

      return {
        items,
        total,
        page,
        pageSize,
        totalPages,
        orphanCount,
      };
    },

    async listOrphans(
      ctx: AuthContext,
      spaceId?: string | null,
    ): Promise<MediaWithRefsDto[]> {
      const scopeCondition = await buildReadScopeCondition(ctx, spaceId);
      const rows = await db
        .select()
        .from(schema.media)
        .where(and(scopeCondition, orphanCondition))
        .orderBy(desc(schema.media.createdAt), desc(schema.media.id));
      return rows.map((row) => ({
        ...toMediaDto(row),
        refNodeIds: [],
        refCount: 0,
      }));
    },

    async getMediaMeta(
      ctx: AuthContext,
      mediaId: string,
    ): Promise<MediaDto | null> {
      const row = await getAccessibleMediaRow(ctx, mediaId);
      return row ? toMediaDto(row) : null;
    },

    async findExistingMediaIds(
      ctx: AuthContext,
      mediaIds: string[],
    ): Promise<string[]> {
      const uniqueIds = [...new Set(mediaIds.map((id) => id.trim()).filter(Boolean))];
      if (uniqueIds.length === 0) return [];

      const accessibleSpaces = new Set(await listAccessibleSpaceIds(ctx));
      const rows = await db
        .select({
          id: schema.media.id,
          spaceId: schema.media.spaceId,
          createdBy: schema.media.createdBy,
        })
        .from(schema.media)
        .where(inArray(schema.media.id, uniqueIds));

      return rows
        .filter((row) =>
          row.spaceId === null
            ? row.createdBy === ctx.userId
            : accessibleSpaces.has(row.spaceId),
        )
        .map((row) => row.id);
    },

    async readMediaStream(
      ctx: AuthContext,
      mediaId: string,
    ): Promise<{ meta: MediaDto; data: Buffer } | null> {
      const row = await getAccessibleMediaRow(ctx, mediaId);
      if (!row) return null;

      const data = await storage.read(row.storageKey);
      if (!data) return null;

      return { meta: toMediaDto(row), data };
    },

    async readMediaThumbnail(
      ctx: AuthContext,
      mediaId: string,
      width = GALLERY_THUMB_WIDTH,
    ): Promise<MediaReadPayload | null> {
      const row = await getAccessibleMediaRow(ctx, mediaId);
      if (!row) return null;

      const meta = toMediaDto(row);
      const originalEtag = `"${meta.sha256}"`;
      if (!shouldGenerateThumbnail(meta)) {
        const data = await storage.read(row.storageKey);
        if (!data) return null;
        return {
          meta,
          data,
          contentType: meta.mimeType,
          etag: originalEtag,
          isThumbnail: false,
        };
      }

      const thumbWidth = Math.max(64, Math.min(Math.trunc(width), 1600));
      const thumbKey = buildThumbnailStorageKey(row.storageKey, thumbWidth);
      const thumbEtag = buildThumbnailEtag(meta.sha256, thumbWidth);

      const cached = await storage.read(thumbKey);
      if (cached) {
        return {
          meta,
          data: cached,
          contentType: "image/webp",
          etag: thumbEtag,
          isThumbnail: true,
        };
      }

      let pending = inFlightThumbs.get(thumbKey);
      if (!pending) {
        pending = (async (): Promise<ThumbnailBuildOutcome> => {
          const original = await storage.read(row.storageKey);
          if (!original) {
            return { status: "missing" };
          }
          const thumbData = await generateWebpThumbnail(original, thumbWidth);
          if (!thumbData) {
            return { status: "fallback", data: original };
          }
          await storage
            .write(thumbKey, thumbData, { contentType: "image/webp" })
            .catch(() => {});
          return { status: "thumb", data: thumbData };
        })().finally(() => {
          inFlightThumbs.delete(thumbKey);
        });
        inFlightThumbs.set(thumbKey, pending);
      }

      const outcome = await pending;
      if (outcome.status === "missing") {
        return null;
      }
      if (outcome.status === "thumb") {
        return {
          meta,
          data: outcome.data,
          contentType: "image/webp",
          etag: thumbEtag,
          isThumbnail: true,
        };
      }
      return {
        meta,
        data: outcome.data,
        contentType: meta.mimeType,
        etag: originalEtag,
        isThumbnail: false,
      };
    },

    async deleteMedia(ctx: AuthContext, mediaId: string): Promise<void> {
      const rows = await db
        .select()
        .from(schema.media)
        .where(eq(schema.media.id, mediaId))
        .limit(1);
      const row = rows[0];
      if (!row) {
        throw new NotFoundError("Media not found");
      }

      let targetUserIds: string[];
      if (row.spaceId) {
        await assertSpaceRole(db, ctx, row.spaceId, "editor");
        targetUserIds = await getSpaceMemberUserIds(db, row.spaceId);
      } else {
        requireWritePermission(ctx);
        if (row.createdBy !== ctx.userId) {
          throw new NotFoundError("Media not found");
        }
        targetUserIds = [ctx.userId];
      }

      await db.delete(schema.media).where(eq(schema.media.id, mediaId));
      await deleteStorageIfUnreferenced(row.storageKey);

      realtime.publish(
        {
          type: "media.deleted",
          spaceId: row.spaceId,
          mediaId: row.id,
          actorId: ctx.userId,
          actorType: ctx.actorType,
          actorLabel: ctx.tokenName,
        },
        { targetUserIds },
      );
    },

    async deleteOrphans(
      ctx: AuthContext,
      spaceId?: string | null,
    ): Promise<MediaOrphanCleanupResultDto> {
      const writableCondition = await buildWritableScopeCondition(ctx, spaceId);
      const candidates = await db
        .select({
          id: schema.media.id,
          spaceId: schema.media.spaceId,
          storageKey: schema.media.storageKey,
        })
        .from(schema.media)
        .where(and(writableCondition, orphanCondition));

      if (candidates.length === 0) {
        return { deletedCount: 0 };
      }

      const deleted: Array<{ id: string; spaceId: string | null; storageKey: string }> = [];
      for (let i = 0; i < candidates.length; i += ORPHAN_DELETE_BATCH_SIZE) {
        const batchIds = candidates.slice(i, i + ORPHAN_DELETE_BATCH_SIZE).map((r) => r.id);
        const removedRows = await db
          .delete(schema.media)
          .where(and(inArray(schema.media.id, batchIds), orphanCondition))
          .returning({
            id: schema.media.id,
            spaceId: schema.media.spaceId,
            storageKey: schema.media.storageKey,
          });
        deleted.push(...removedRows);
      }

      if (deleted.length === 0) {
        return { deletedCount: 0 };
      }

      const uniqueStorageKeys = [...new Set(deleted.map((r) => r.storageKey))];
      for (const storageKey of uniqueStorageKeys) {
        await deleteStorageIfUnreferenced(storageKey);
      }

      const memberIdsBySpace = new Map<string, string[]>();
      for (const item of deleted) {
        let targetUserIds: string[];
        if (item.spaceId) {
          const cached = memberIdsBySpace.get(item.spaceId);
          if (cached) {
            targetUserIds = cached;
          } else {
            targetUserIds = await getSpaceMemberUserIds(db, item.spaceId);
            memberIdsBySpace.set(item.spaceId, targetUserIds);
          }
        } else {
          targetUserIds = [ctx.userId];
        }
        realtime.publish(
          {
            type: "media.deleted",
            spaceId: item.spaceId,
            mediaId: item.id,
            actorId: ctx.userId,
            actorType: ctx.actorType,
            actorLabel: ctx.tokenName,
          },
          { targetUserIds },
        );
      }

      return { deletedCount: deleted.length };
    },

    async syncRefsForNode(nodeId: string, content: string): Promise<void> {
      const candidateIds = extractAllMediaIds(content);
      const existingRows = await db
        .select({ mediaId: schema.mediaRefs.mediaId })
        .from(schema.mediaRefs)
        .where(eq(schema.mediaRefs.nodeId, nodeId));

      if (candidateIds.length === 0) {
        if (existingRows.length > 0) {
          await db
            .delete(schema.mediaRefs)
            .where(eq(schema.mediaRefs.nodeId, nodeId));
        }
        return;
      }

      const nodeRows = await db
        .select({ spaceId: schema.nodes.spaceId })
        .from(schema.nodes)
        .where(eq(schema.nodes.id, nodeId))
        .limit(1);

      const nodeSpaceId = nodeRows[0]?.spaceId;
      if (!nodeSpaceId) {
        if (existingRows.length > 0) {
          await db
            .delete(schema.mediaRefs)
            .where(eq(schema.mediaRefs.nodeId, nodeId));
        }
        return;
      }

      const validMediaRows = await db
        .select({ id: schema.media.id })
        .from(schema.media)
        .where(
          and(
            inArray(schema.media.id, candidateIds),
            or(eq(schema.media.spaceId, nodeSpaceId), isNull(schema.media.spaceId)),
          ),
        );

      const existingSet = new Set(existingRows.map((r) => r.mediaId));
      const validSet = new Set(validMediaRows.map((m) => m.id));
      if (
        existingSet.size === validSet.size &&
        [...validSet].every((id) => existingSet.has(id))
      ) {
        return;
      }

      await db
        .delete(schema.mediaRefs)
        .where(eq(schema.mediaRefs.nodeId, nodeId));

      if (validMediaRows.length === 0) {
        return;
      }

      await db
        .insert(schema.mediaRefs)
        .values(validMediaRows.map((m) => ({ mediaId: m.id, nodeId })))
        .onConflictDoNothing();
    },
  };
}

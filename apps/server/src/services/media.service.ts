import crypto from "node:crypto";
import {
  API_ROUTES,
  extractMediaIdsFromContent,
  type MediaDto,
  type MediaWithRefsDto,
} from "@merak/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { MerakDb } from "../auth/index.js";
import {
  canAccessSpace,
  requireSpaceAccess,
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
import { BadRequestError, NotFoundError } from "./errors.js";
import type {
  AuthContext,
  ConsumeUploadTicketResult,
  CreateUploadTicketInput,
  MediaService,
  RealtimeBroadcaster,
  UploadMediaInput,
  UploadTicketResult,
} from "./types.js";

type MediaRow = typeof schema.media.$inferSelect;

function toMediaDto(row: MediaRow): MediaDto {
  return {
    id: row.id,
    orgId: row.orgId,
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
      typeof parsed.ctx.orgId !== "string" ||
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

  function pruneExpiredConsumedTickets(nowMs = Date.now()): void {
    for (const [jti, expiresAtMs] of consumedTicketIds.entries()) {
      if (expiresAtMs <= nowMs) {
        consumedTicketIds.delete(jti);
      }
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
      requireWritePermission(ctx);

      const spaceId = input.spaceId ?? null;
      if (spaceId !== null) {
        const spaceRows = await db
          .select({ id: schema.spaces.id })
          .from(schema.spaces)
          .where(
            and(eq(schema.spaces.id, spaceId), eq(schema.spaces.orgId, ctx.orgId)),
          )
          .limit(1);
        if (spaceRows.length === 0) {
          throw new NotFoundError("Space not found");
        }
        requireSpaceAccess(ctx, spaceId);
      }

      const sha256 = computeSha256(input.data);
      const existingRows = await db
        .select()
        .from(schema.media)
        .where(
          and(eq(schema.media.orgId, ctx.orgId), eq(schema.media.sha256, sha256)),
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
      const storageKey = buildStorageKey(ctx.orgId, sha256);
      await storage.write(storageKey, input.data, {
        contentType: input.mimeType,
      });

      const now = new Date().toISOString();
      const row: MediaRow = {
        id,
        orgId: ctx.orgId,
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

      realtime.publish({
        type: "media.created",
        orgId: ctx.orgId,
        spaceId,
        mediaId: id,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
      });

      return toMediaDto(row);
    },

    async createUploadTicket(
      ctx: AuthContext,
      input: CreateUploadTicketInput,
    ): Promise<UploadTicketResult> {
      requireWritePermission(ctx);
      pruneExpiredConsumedTickets();

      const spaceId = input.spaceId ?? null;
      if (spaceId !== null) {
        const spaceRows = await db
          .select({ id: schema.spaces.id })
          .from(schema.spaces)
          .where(
            and(eq(schema.spaces.id, spaceId), eq(schema.spaces.orgId, ctx.orgId)),
          )
          .limit(1);
        if (spaceRows.length === 0) {
          throw new NotFoundError("Space not found");
        }
        requireSpaceAccess(ctx, spaceId);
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
      if (spaceId) {
        requireSpaceAccess(ctx, spaceId);
      }

      const rows = await db
        .select()
        .from(schema.media)
        .where(
          spaceId
            ? and(
                eq(schema.media.orgId, ctx.orgId),
                eq(schema.media.spaceId, spaceId),
              )
            : eq(schema.media.orgId, ctx.orgId),
        )
        .orderBy(desc(schema.media.createdAt));

      const scopedRows = rows.filter(
        (row) => row.spaceId === null || canAccessSpace(ctx, row.spaceId),
      );
      return hydrateWithRefs(scopedRows);
    },

    async listOrphans(ctx: AuthContext): Promise<MediaWithRefsDto[]> {
      const all = await this.listMedia(ctx);
      return all.filter((item) => item.refCount === 0);
    },

    async getMediaMeta(
      ctx: AuthContext,
      mediaId: string,
    ): Promise<MediaDto | null> {
      const rows = await db
        .select()
        .from(schema.media)
        .where(
          and(eq(schema.media.id, mediaId), eq(schema.media.orgId, ctx.orgId)),
        )
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      if (row.spaceId) {
        requireSpaceAccess(ctx, row.spaceId);
      }
      return toMediaDto(row);
    },

    async findExistingMediaIds(
      ctx: AuthContext,
      mediaIds: string[],
    ): Promise<string[]> {
      const uniqueIds = [...new Set(mediaIds.map((id) => id.trim()).filter(Boolean))];
      if (uniqueIds.length === 0) return [];
      const rows = await db
        .select({ id: schema.media.id, spaceId: schema.media.spaceId })
        .from(schema.media)
        .where(
          and(
            eq(schema.media.orgId, ctx.orgId),
            inArray(schema.media.id, uniqueIds),
          ),
        );
      return rows
        .filter((row) => row.spaceId === null || canAccessSpace(ctx, row.spaceId))
        .map((row) => row.id);
    },

    async readMediaStream(
      ctx: AuthContext,
      mediaId: string,
    ): Promise<{ meta: MediaDto; data: Buffer } | null> {
      const rows = await db
        .select()
        .from(schema.media)
        .where(
          and(eq(schema.media.id, mediaId), eq(schema.media.orgId, ctx.orgId)),
        )
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      if (row.spaceId) {
        requireSpaceAccess(ctx, row.spaceId);
      }

      const data = await storage.read(row.storageKey);
      if (!data) return null;

      return {
        meta: toMediaDto(row),
        data,
      };
    },

    async deleteMedia(ctx: AuthContext, mediaId: string): Promise<void> {
      requireWritePermission(ctx);

      const rows = await db
        .select()
        .from(schema.media)
        .where(
          and(eq(schema.media.id, mediaId), eq(schema.media.orgId, ctx.orgId)),
        )
        .limit(1);
      const row = rows[0];
      if (!row) {
        throw new NotFoundError("Media not found");
      }
      if (row.spaceId) {
        requireSpaceAccess(ctx, row.spaceId);
      }

      await db
        .delete(schema.media)
        .where(
          and(eq(schema.media.id, mediaId), eq(schema.media.orgId, ctx.orgId)),
        );

      const remaining = await db
        .select({ id: schema.media.id })
        .from(schema.media)
        .where(eq(schema.media.storageKey, row.storageKey))
        .limit(1);

      if (remaining.length === 0) {
        await storage.delete(row.storageKey);
      }

      realtime.publish({
        type: "media.deleted",
        orgId: ctx.orgId,
        spaceId: row.spaceId,
        mediaId: row.id,
        actorId: ctx.userId,
        actorType: ctx.actorType,
        actorLabel: ctx.tokenName,
      });
    },

    async syncRefsForNode(nodeId: string, content: string): Promise<void> {
      await db
        .delete(schema.mediaRefs)
        .where(eq(schema.mediaRefs.nodeId, nodeId));

      const candidateIds = extractAllMediaIds(content);
      if (candidateIds.length === 0) {
        return;
      }

      const nodeRows = await db
        .select({ orgId: schema.spaces.orgId })
        .from(schema.nodes)
        .innerJoin(schema.spaces, eq(schema.nodes.spaceId, schema.spaces.id))
        .where(eq(schema.nodes.id, nodeId))
        .limit(1);

      const nodeOrgId = nodeRows[0]?.orgId;
      if (!nodeOrgId) {
        return;
      }

      const validMediaRows = await db
        .select({ id: schema.media.id })
        .from(schema.media)
        .where(
          and(
            eq(schema.media.orgId, nodeOrgId),
            inArray(schema.media.id, candidateIds),
          ),
        );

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

import { API_ROUTES } from "@merak/shared";
import type { Hono } from "hono";
import { getAuthContext } from "../auth/middleware.js";
import {
  buildThumbnailEtag,
  GALLERY_THUMB_WIDTH,
  shouldGenerateThumbnail,
} from "../media/thumbnails.js";
import { BadRequestError, NotFoundError } from "../services/errors.js";
import type { AppServices } from "../services/types.js";

const MEDIA_CACHE_CONTROL = "private, max-age=31536000, immutable";

function parseQueryPositiveInt(value: string | undefined, fieldName: string): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new BadRequestError(`${fieldName} must be a positive integer`);
  }
  return num;
}

function parseQueryBoolean(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

function stripWeakEtagPrefix(tag: string): string {
  return tag.startsWith("W/") || tag.startsWith("w/") ? tag.slice(2).trim() : tag;
}

function matchesIfNoneMatch(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === "*") return true;
  const target = stripWeakEtagPrefix(etag);
  return trimmed
    .split(",")
    .some((candidate) => stripWeakEtagPrefix(candidate.trim()) === target);
}

function buildThumbnailFilename(filename: string): string {
  const stem = filename.replace(/\.[^.]+$/, "") || "thumbnail";
  return `${stem}.webp`;
}

function parseOptionalPositiveInt(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new BadRequestError("Dimension values must be positive integers");
  }
  return num;
}

function sanitizeHeaderFilename(filename: string): string {
  return filename.replace(/[\r\n"\\]/g, "_");
}

/**
 * Build an RFC 6266 / RFC 5987 compliant Content-Disposition value.
 *
 * HTTP header values must be ByteStrings (latin1); any code point > 0xFF makes
 * the runtime throw while serialising the response, which surfaced as a 500 for
 * every media asset with a non-ASCII (e.g. Chinese) filename. Emit an ASCII-only
 * `filename` fallback plus an RFC 5987 `filename*=UTF-8''<pct-encoded>` so modern
 * clients still get the real name.
 */
function buildContentDisposition(dispositionType: string, rawFilename: string): string {
  const safe = sanitizeHeaderFilename(rawFilename);
  // ASCII fallback: replace every non-printable-ASCII run with "_" for old clients.
  const asciiFallback = safe.replace(/[^\x20-\x7e]/g, "_") || "file";
  const encoded = encodeURIComponent(safe).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

const ACTIVE_OR_SCRIPT_MIME_PREFIXES = [
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/xml",
  "application/xml",
];

function isScriptCapableMime(mimeType: string): boolean {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    ACTIVE_OR_SCRIPT_MIME_PREFIXES.includes(normalized) ||
    normalized.endsWith("+xml")
  );
}

export function mountMediaRoutes(
  app: Hono<any, any, any>,
  services: AppServices,
): void {
  // Register /api/media/orphans BEFORE /api/media/:mediaId.
  app.get(API_ROUTES.mediaOrphans, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.query("spaceId") || undefined;
    const page = parseQueryPositiveInt(c.req.query("page"), "page");
    const pageSize = parseQueryPositiveInt(c.req.query("pageSize"), "pageSize");
    if (page !== undefined || pageSize !== undefined) {
      const paged = await services.media.listMediaPage(ctx, {
        spaceId,
        orphansOnly: true,
        page,
        pageSize,
      });
      return c.json(paged);
    }
    const orphans = await services.media.listOrphans(ctx, spaceId);
    return c.json(orphans);
  });

  app.delete(API_ROUTES.mediaOrphans, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.query("spaceId") || undefined;
    const result = await services.media.deleteOrphans(ctx, spaceId);
    return c.json(result);
  });

  app.get(API_ROUTES.media, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.query("spaceId") || undefined;
    const orphansOnly = parseQueryBoolean(c.req.query("orphansOnly"));
    const page = parseQueryPositiveInt(c.req.query("page"), "page");
    const pageSize = parseQueryPositiveInt(c.req.query("pageSize"), "pageSize");
    if (page !== undefined || pageSize !== undefined || orphansOnly) {
      const paged = await services.media.listMediaPage(ctx, {
        spaceId,
        orphansOnly,
        page,
        pageSize,
      });
      return c.json(paged);
    }
    const list = await services.media.listMedia(ctx, spaceId);
    return c.json(list);
  });

  app.post(API_ROUTES.media, async (c) => {
    const ctx = getAuthContext(c);

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new BadRequestError("Expected multipart/form-data request");
    }

    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof Blob)) {
      throw new BadRequestError('Missing "file" field in form data');
    }

    const arrayBuffer = await fileEntry.arrayBuffer();
    const data = Buffer.from(arrayBuffer);
    const filename =
      "name" in fileEntry && typeof fileEntry.name === "string" && fileEntry.name.trim()
        ? fileEntry.name.trim()
        : "upload";
    const mimeType = fileEntry.type || "application/octet-stream";

    const spaceIdEntry = formData.get("spaceId");
    const spaceId =
      typeof spaceIdEntry === "string" && spaceIdEntry.trim().length > 0
        ? spaceIdEntry.trim()
        : null;
    const width = parseOptionalPositiveInt(formData.get("width"));
    const height = parseOptionalPositiveInt(formData.get("height"));

    const uploaded = await services.media.uploadMedia(ctx, {
      spaceId,
      filename,
      mimeType,
      data,
      width,
      height,
    });

    return c.json(uploaded, 201);
  });

  app.get(`${API_ROUTES.media}/:mediaId`, async (c) => {
    const ctx = getAuthContext(c);
    const mediaId = c.req.param("mediaId");
    const wantsThumb = parseQueryBoolean(c.req.query("thumb"));
    const ifNoneMatch = c.req.header("if-none-match");

    const meta = await services.media.getMediaMeta(ctx, mediaId);
    if (!meta) {
      throw new NotFoundError("Media not found");
    }

    const expectThumb = wantsThumb && shouldGenerateThumbnail(meta);
    const expectedEtag = expectThumb
      ? buildThumbnailEtag(meta.sha256, GALLERY_THUMB_WIDTH)
      : `"${meta.sha256}"`;

    if (matchesIfNoneMatch(ifNoneMatch, expectedEtag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: expectedEtag,
          "Cache-Control": MEDIA_CACHE_CONTROL,
        },
      });
    }

    const payload = expectThumb
      ? await services.media.readMediaThumbnail(ctx, mediaId, GALLERY_THUMB_WIDTH)
      : await services.media.readMediaStream(ctx, mediaId).then((res) =>
          res
            ? {
                meta: res.meta,
                data: res.data,
                contentType: res.meta.mimeType,
                etag: `"${res.meta.sha256}"`,
                isThumbnail: false,
              }
            : null,
        );

    if (!payload) {
      throw new NotFoundError("Media not found");
    }

    if (matchesIfNoneMatch(ifNoneMatch, payload.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: payload.etag,
          "Cache-Control": MEDIA_CACHE_CONTROL,
        },
      });
    }

    const forceAttachment = !payload.isThumbnail && isScriptCapableMime(payload.contentType);
    const dispositionType = forceAttachment ? "attachment" : "inline";
    const dispositionName = payload.isThumbnail
      ? buildThumbnailFilename(payload.meta.filename)
      : payload.meta.filename;

    const headers: Record<string, string> = {
      "Content-Type": payload.contentType,
      "Content-Length": String(payload.data.byteLength),
      "Cache-Control": MEDIA_CACHE_CONTROL,
      ETag: payload.etag,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": buildContentDisposition(dispositionType, dispositionName),
    };
    if (forceAttachment) {
      headers["Content-Security-Policy"] = "sandbox; default-src 'none'";
    }

    return new Response(new Uint8Array(payload.data), {
      status: 200,
      headers,
    });
  });

  app.delete(`${API_ROUTES.media}/:mediaId`, async (c) => {
    const ctx = getAuthContext(c);
    const mediaId = c.req.param("mediaId");
    await services.media.deleteMedia(ctx, mediaId);
    return c.body(null, 204);
  });

  // Public single-use upload ticket endpoint (authenticated by high-entropy ticket token).
  app.post("/api/upload-tickets/:ticket", async (c) => {
    const ticket = c.req.param("ticket");
    const contentType = c.req.header("content-type") ?? "";

    if (contentType.toLowerCase().includes("multipart/form-data")) {
      let formData: FormData;
      try {
        formData = await c.req.formData();
      } catch {
        throw new BadRequestError("Invalid multipart/form-data payload");
      }
      const fileEntry = formData.get("file");
      if (!(fileEntry instanceof Blob)) {
        throw new BadRequestError('Missing "file" field in form data');
      }
      const data = Buffer.from(await fileEntry.arrayBuffer());
      const filename =
        "name" in fileEntry && typeof fileEntry.name === "string" && fileEntry.name.trim()
          ? fileEntry.name.trim()
          : undefined;
      const uploaded = await services.media.consumeUploadTicket(ticket, {
        data,
        filename,
        mimeType: fileEntry.type || undefined,
      });
      return c.json(uploaded, 201);
    }

    const data = Buffer.from(await c.req.arrayBuffer());
    const mimeType = contentType.split(";")[0]?.trim() || undefined;
    const uploaded = await services.media.consumeUploadTicket(ticket, {
      data,
      mimeType,
    });
    return c.json(uploaded, 201);
  });
}

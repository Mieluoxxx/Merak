import { API_ROUTES } from "@merak/shared";
import type { Hono } from "hono";
import { getAuthContext } from "../auth/middleware.js";
import { BadRequestError, NotFoundError } from "../services/errors.js";
import type { AppServices } from "../services/types.js";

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
    const orphans = await services.media.listOrphans(ctx);
    return c.json(orphans);
  });

  app.get(API_ROUTES.media, async (c) => {
    const ctx = getAuthContext(c);
    const spaceId = c.req.query("spaceId") || undefined;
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
    const result = await services.media.readMediaStream(ctx, mediaId);
    if (!result) {
      throw new NotFoundError("Media not found");
    }

    const { meta, data } = result;
    const forceAttachment = isScriptCapableMime(meta.mimeType);
    const dispositionType = forceAttachment ? "attachment" : "inline";
    const headers: Record<string, string> = {
      "Content-Type": meta.mimeType,
      "Content-Length": String(data.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
      ETag: `"${meta.sha256}"`,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `${dispositionType}; filename="${sanitizeHeaderFilename(meta.filename)}"`,
    };
    if (forceAttachment) {
      headers["Content-Security-Policy"] = "sandbox; default-src 'none'";
    }

    return new Response(new Uint8Array(data), {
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

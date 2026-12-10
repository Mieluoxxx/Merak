import sharp from "sharp";
import { normalizeStorageKey } from "./storage.js";

export const GALLERY_THUMB_WIDTH = 520;
const GALLERY_THUMB_QUALITY = 78;
// Avoid re-encoding already compact WebP assets that already fit within the card thumbnail width.
const SMALL_WEBP_BYPASS_BYTES = 48 * 1024;

const RASTER_THUMB_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/tiff",
  "image/bmp",
]);

export function normalizeMimeType(mimeType: string): string {
  return mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function shouldGenerateThumbnail(meta: {
  mimeType: string;
  sizeBytes: number;
  width: number | null;
}): boolean {
  const mime = normalizeMimeType(meta.mimeType);
  if (!RASTER_THUMB_MIME_TYPES.has(mime)) {
    return false;
  }
  if (
    mime === "image/webp" &&
    meta.sizeBytes <= SMALL_WEBP_BYPASS_BYTES &&
    meta.width !== null &&
    meta.width <= GALLERY_THUMB_WIDTH
  ) {
    return false;
  }
  return true;
}

export function buildThumbnailStorageKey(
  storageKey: string,
  width = GALLERY_THUMB_WIDTH,
): string {
  return `_thumbs/${normalizeStorageKey(storageKey)}_w${width}.webp`;
}

export function buildThumbnailEtag(
  sha256: string,
  width = GALLERY_THUMB_WIDTH,
): string {
  return `"${sha256}-thumb-w${width}"`;
}

export async function generateWebpThumbnail(
  source: Buffer,
  width = GALLERY_THUMB_WIDTH,
): Promise<Buffer | null> {
  try {
    return await sharp(source, { animated: false, failOn: "none" })
      .rotate()
      .resize({
        width,
        withoutEnlargement: true,
        fit: "inside",
      })
      .webp({
        quality: GALLERY_THUMB_QUALITY,
        effort: 4,
      })
      .toBuffer();
  } catch {
    return null;
  }
}

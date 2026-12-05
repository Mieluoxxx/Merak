import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzipSync, gzip, gzipSync } from "node:zlib";

const gzipAsync = promisify(gzip);

export type RevisionBlobEncoding = "utf8" | "gzip";

export interface EncodedRevisionBlob {
  sha256: string;
  encoding: RevisionBlobEncoding;
  rawBytes: number;
  storedBytes: number;
  data: Buffer;
}

const GZIP_MIN_BYTES = 512;

export interface RevisionContentHash {
  sha256: string;
  rawBuf: Buffer;
}

export function hashRevisionContent(content: string): RevisionContentHash {
  const rawBuf = Buffer.from(content, "utf8");
  const sha256 = createHash("sha256").update(rawBuf).digest("hex");
  return { sha256, rawBuf };
}

export function encodeRevisionBlob(content: string): EncodedRevisionBlob {
  const { sha256, rawBuf } = hashRevisionContent(content);

  if (rawBuf.byteLength >= GZIP_MIN_BYTES) {
    const compressed = gzipSync(rawBuf, { level: 4 });
    if (compressed.byteLength < rawBuf.byteLength) {
      return {
        sha256,
        encoding: "gzip",
        rawBytes: rawBuf.byteLength,
        storedBytes: compressed.byteLength,
        data: compressed,
      };
    }
  }

  return {
    sha256,
    encoding: "utf8",
    rawBytes: rawBuf.byteLength,
    storedBytes: rawBuf.byteLength,
    data: rawBuf,
  };
}

export async function encodeRevisionBlobAsync(
  content: string,
  prehashed?: { sha256: string; rawBuf: Buffer },
): Promise<EncodedRevisionBlob> {
  const { sha256, rawBuf } = prehashed ?? hashRevisionContent(content);

  if (rawBuf.byteLength >= GZIP_MIN_BYTES) {
    const compressed = await gzipAsync(rawBuf, { level: 4 });
    if (compressed.byteLength < rawBuf.byteLength) {
      return {
        sha256,
        encoding: "gzip",
        rawBytes: rawBuf.byteLength,
        storedBytes: compressed.byteLength,
        data: compressed,
      };
    }
  }

  return {
    sha256,
    encoding: "utf8",
    rawBytes: rawBuf.byteLength,
    storedBytes: rawBuf.byteLength,
    data: rawBuf,
  };
}

export function decodeRevisionBlob(row: {
  encoding: string;
  data: Buffer | Uint8Array;
}): string {
  const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
  if (row.encoding === "gzip") {
    return gunzipSync(buf).toString("utf8");
  }
  return buf.toString("utf8");
}

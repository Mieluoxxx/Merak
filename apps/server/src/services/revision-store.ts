import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

export type RevisionBlobEncoding = "utf8" | "gzip";

export interface EncodedRevisionBlob {
  sha256: string;
  encoding: RevisionBlobEncoding;
  rawBytes: number;
  storedBytes: number;
  data: Buffer;
}

const GZIP_MIN_BYTES = 512;

export function encodeRevisionBlob(content: string): EncodedRevisionBlob {
  const rawBuf = Buffer.from(content, "utf8");
  const sha256 = createHash("sha256").update(rawBuf).digest("hex");

  if (rawBuf.byteLength >= GZIP_MIN_BYTES) {
    const compressed = gzipSync(rawBuf, { level: 6 });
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

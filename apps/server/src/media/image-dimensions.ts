export interface ImageDimensions {
  width: number;
  height: number;
}

function isValidDim(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 65535;
}

function parsePng(buf: Buffer): ImageDimensions | null {
  if (buf.length < 24) return null;
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return null;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return isValidDim(width) && isValidDim(height) ? { width, height } : null;
}

function parseGif(buf: Buffer): ImageDimensions | null {
  if (buf.length < 10) return null;
  const header = buf.subarray(0, 6).toString("ascii");
  if (header !== "GIF87a" && header !== "GIF89a") return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  return isValidDim(width) && isValidDim(height) ? { width, height } : null;
}

function parseWebp(buf: Buffer): ImageDimensions | null {
  if (buf.length < 30) return null;
  if (buf.subarray(0, 4).toString("ascii") !== "RIFF") return null;
  if (buf.subarray(8, 12).toString("ascii") !== "WEBP") return null;

  const chunk = buf.subarray(12, 16).toString("ascii");
  if (chunk === "VP8 " && buf.length >= 30) {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return isValidDim(width) && isValidDim(height) ? { width, height } : null;
  }
  if (chunk === "VP8L" && buf.length >= 25) {
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return isValidDim(width) && isValidDim(height) ? { width, height } : null;
  }
  if (chunk === "VP8X" && buf.length >= 30) {
    const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
    const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
    return isValidDim(width) && isValidDim(height) ? { width, height } : null;
  }
  return null;
}

function parseJpeg(buf: Buffer): ImageDimensions | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 3 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset++;

    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= buf.length) break;

    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof && segLen >= 7) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return isValidDim(width) && isValidDim(height) ? { width, height } : null;
    }
    offset += segLen;
  }
  return null;
}

function parseSvg(buf: Buffer): ImageDimensions | null {
  const head = buf.subarray(0, Math.min(buf.length, 4096)).toString("utf8");
  const svgMatch = /<svg\b([^>]*)>/i.exec(head);
  if (!svgMatch?.[1]) return null;
  const attrs = svgMatch[1];

  const parsePx = (name: string): number | null => {
    const m = new RegExp(`\\b${name}\\s*=\\s*["']\\s*(\\d+(?:\\.\\d+)?)(?:px)?\\s*["']`, "i").exec(attrs);
    if (!m?.[1]) return null;
    const n = Math.round(Number(m[1]));
    return isValidDim(n) ? n : null;
  };

  const w = parsePx("width");
  const h = parsePx("height");
  if (w && h) return { width: w, height: h };

  const vb = /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*["']/i.exec(
    attrs,
  );
  if (vb?.[1] && vb?.[2]) {
    const vw = Math.round(Number(vb[1]));
    const vh = Math.round(Number(vb[2]));
    if (isValidDim(vw) && isValidDim(vh)) return { width: vw, height: vh };
  }
  return null;
}

export function detectImageDimensions(
  buffer: Buffer,
  mimeType: string,
): ImageDimensions | null {
  const mime = mimeType.toLowerCase();
  if (mime.includes("png")) return parsePng(buffer);
  if (mime.includes("jpeg") || mime.includes("jpg")) return parseJpeg(buffer);
  if (mime.includes("gif")) return parseGif(buffer);
  if (mime.includes("webp")) return parseWebp(buffer);
  if (mime.includes("svg")) return parseSvg(buffer);

  return parsePng(buffer) ?? parseJpeg(buffer) ?? parseGif(buffer) ?? parseWebp(buffer);
}

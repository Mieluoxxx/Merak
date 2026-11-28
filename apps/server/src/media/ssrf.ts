import dns from "node:dns/promises";
import net from "node:net";
import { BadRequestError } from "../services/errors.js";

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIp(rawIp: string): boolean {
  const ip = rawIp.split("%")[0]!.toLowerCase();
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family !== 6) return true;

  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("fe80:") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
    return true;
  }
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (ip.startsWith("ff")) return true;

  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIP(mapped) === 4) {
      return isPrivateIpv4(mapped);
    }
    const hexParts = mapped.split(":");
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0]!, 16);
      const lo = Number.parseInt(hexParts[1]!, 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIpv4(ipv4);
      }
    }
    return true;
  }

  return false;
}

export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BadRequestError(`Invalid sourceUrl: "${rawUrl}".`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BadRequestError(
      `Unsupported sourceUrl protocol "${parsed.protocol}". Only http: and https: are allowed.`,
    );
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new BadRequestError(`Blocked non-public host "${hostname}".`);
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateIp(hostname)) {
      throw new BadRequestError(`Blocked private or loopback IP "${hostname}".`);
    }
    return parsed;
  }

  let resolved: Array<{ address: string }>;
  try {
    resolved = await dns.lookup(hostname, { all: true });
  } catch {
    throw new BadRequestError(`Failed to resolve host "${hostname}".`);
  }

  if (resolved.length === 0 || resolved.some((entry) => isPrivateIp(entry.address))) {
    throw new BadRequestError(`Host "${hostname}" resolved to a private or unreachable address.`);
  }

  return parsed;
}

export async function safeFetchBuffer(
  rawUrl: string,
  maxBytes: number,
  timeoutMs = 15_000,
): Promise<{ buffer: Buffer; contentType: string | undefined; finalUrl: string }> {
  let currentUrl = (await assertSafeRemoteUrl(rawUrl)).toString();

  for (let hop = 0; hop <= 3; hop++) {
    const response = await fetch(currentUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new BadRequestError(`Redirect from "${currentUrl}" missing Location header.`);
      }
      if (hop === 3) {
        throw new BadRequestError(`Too many redirects fetching "${rawUrl}".`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = (await assertSafeRemoteUrl(nextUrl)).toString();
      continue;
    }

    if (!response.ok) {
      throw new BadRequestError(
        `Failed to fetch sourceUrl "${currentUrl}": HTTP ${response.status} ${response.statusText}.`,
      );
    }

    const declaredLength = response.headers.get("content-length");
    if (declaredLength) {
      const n = Number(declaredLength);
      if (Number.isFinite(n) && n > maxBytes) {
        throw new BadRequestError(`Remote media exceeds maximum allowed size of ${maxBytes} bytes.`);
      }
    }

    let buffer: Buffer;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            throw new BadRequestError(`Remote media exceeds maximum allowed size of ${maxBytes} bytes.`);
          }
          chunks.push(Buffer.from(value));
        }
      }
      buffer = Buffer.concat(chunks);
    } else {
      buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > maxBytes) {
        throw new BadRequestError(`Remote media exceeds maximum allowed size of ${maxBytes} bytes.`);
      }
    }

    return {
      buffer,
      contentType: response.headers.get("content-type")?.split(";")[0]?.trim(),
      finalUrl: currentUrl,
    };
  }

  throw new BadRequestError(`Failed to fetch "${rawUrl}".`);
}

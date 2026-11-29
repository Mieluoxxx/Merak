import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";
import { env } from "../env.js";

export interface RateLimitOptions {
  keyPrefix: string;
  windowMs: number;
  maxRequests: number;
  skip?: (c: Context) => boolean;
}

interface Bucket {
  count: number;
  resetAtMs: number;
}

const MAX_TRACKED_BUCKETS = 10_000;

export function resolveClientIp(c: Context): string {
  if (env.TRUST_PROXY) {
    const cfIp = c.req.header("cf-connecting-ip")?.trim();
    if (cfIp) return cfIp;

    const forwarded = c.req.header("x-forwarded-for");
    if (forwarded) {
      const first = forwarded.split(",")[0]?.trim();
      if (first) return first;
    }

    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) return realIp;
  }

  try {
    const info = getConnInfo(c);
    if (info.remote.address) {
      return info.remote.address;
    }
  } catch {
    // Non-Node runtimes / mocked requests may not carry socket conninfo.
  }

  return "unknown";
}

export function createRateLimitMiddleware(options: RateLimitOptions): MiddlewareHandler {
  const buckets = new Map<string, Bucket>();

  function pruneExpired(nowMs: number): void {
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAtMs <= nowMs) {
        buckets.delete(key);
      }
    }
  }

  return async (c, next) => {
    if (c.req.method === "OPTIONS" || options.skip?.(c)) {
      await next();
      return;
    }

    const nowMs = Date.now();
    if (buckets.size >= MAX_TRACKED_BUCKETS) {
      pruneExpired(nowMs);
    }

    const key = `${options.keyPrefix}:${resolveClientIp(c)}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAtMs <= nowMs) {
      bucket = { count: 0, resetAtMs: nowMs + options.windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, options.maxRequests - bucket.count);
    const resetSeconds = Math.max(1, Math.ceil((bucket.resetAtMs - nowMs) / 1000));

    c.header("X-RateLimit-Limit", String(options.maxRequests));
    c.header("X-RateLimit-Remaining", String(remaining));
    c.header("X-RateLimit-Reset", String(Math.ceil(bucket.resetAtMs / 1000)));

    if (bucket.count > options.maxRequests) {
      c.header("Retry-After", String(resetSeconds));
      return c.json(
        {
          error: "Too many requests. Please slow down and try again shortly.",
          code: "RATE_LIMITED",
        },
        429,
      );
    }

    await next();
  };
}

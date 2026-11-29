import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const DEV_BETTER_AUTH_SECRET = "merak-dev-secret-change-in-production-32chars";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoWebDistCandidate = path.resolve(currentDir, "../../../web/dist");
const cwdWebDistCandidate = path.resolve(process.cwd(), "apps/web/dist");

function parseBooleanFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") {
    return false;
  }
  throw new Error(`Invalid boolean environment value: "${value}"`);
}

function parseCsvList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function resolveDefaultStaticDir(): string | undefined {
  if (fs.existsSync(repoWebDistCandidate)) return repoWebDistCandidate;
  if (fs.existsSync(cwdWebDistCandidate)) return cwdWebDistCandidate;
  return undefined;
}

const dataDirDefault = path.resolve(process.cwd(), "data");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().trim().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATA_DIR: z.string().default(dataDirDefault),
  DB_PATH: z.string().optional(),
  MEDIA_DIR: z.string().optional(),
  BACKUP_DIR: z.string().optional(),
  BACKUP_ENABLED: z.string().optional(),
  BACKUP_INTERVAL_HOURS: z.coerce.number().min(0.25).max(24 * 30).default(6),
  BACKUP_RETENTION_COUNT: z.coerce.number().int().min(1).max(365).default(30),
  BETTER_AUTH_SECRET: z.string().min(16).optional(),
  PUBLIC_BASE_URL: z.string().url().optional(),
  BETTER_AUTH_URL: z.string().url().optional(),
  WEB_ORIGIN: z.string().optional(),
  CORS_ORIGINS: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  SERVE_STATIC: z.string().optional(),
  STATIC_DIR: z.string().optional(),
  DEFAULT_REGISTRATION_MODE: z.enum(["open", "invite_only", "closed"]).default("open"),
  ADMIN_EMAILS: z.string().optional(),
  MAX_JSON_BODY_BYTES: z.coerce
    .number()
    .int()
    .min(64 * 1024)
    .max(64 * 1024 * 1024)
    .default(8 * 1024 * 1024),
  MAX_MEDIA_BODY_BYTES: z.coerce
    .number()
    .int()
    .min(1024 * 1024)
    .max(100 * 1024 * 1024)
    .default(26 * 1024 * 1024),
});

const parsed = envSchema.parse(process.env);
const isProduction = parsed.NODE_ENV === "production";

const authSecret = parsed.BETTER_AUTH_SECRET ?? DEV_BETTER_AUTH_SECRET;
if (isProduction) {
  if (!parsed.BETTER_AUTH_SECRET || authSecret === DEV_BETTER_AUTH_SECRET) {
    throw new Error(
      "BETTER_AUTH_SECRET must be set to a strong random secret in production (e.g. `openssl rand -base64 32`).",
    );
  }
  if (authSecret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be at least 32 characters long in production.");
  }
}

const resolvedDataDir = path.resolve(parsed.DATA_DIR);
const publicBaseUrl = parsed.PUBLIC_BASE_URL
  ? stripTrailingSlash(parsed.PUBLIC_BASE_URL)
  : undefined;
const betterAuthUrl = stripTrailingSlash(
  parsed.BETTER_AUTH_URL ?? publicBaseUrl ?? `http://localhost:${parsed.PORT}`,
);
const webOrigin = stripTrailingSlash(
  parsed.WEB_ORIGIN ?? publicBaseUrl ?? "http://localhost:5173",
);

const corsOriginSet = new Set<string>([webOrigin]);
if (publicBaseUrl) corsOriginSet.add(publicBaseUrl);
for (const origin of parseCsvList(parsed.CORS_ORIGINS)) {
  corsOriginSet.add(stripTrailingSlash(origin));
}

const staticDir = parsed.STATIC_DIR
  ? path.resolve(parsed.STATIC_DIR)
  : resolveDefaultStaticDir();
const serveStatic = parseBooleanFlag(parsed.SERVE_STATIC, Boolean(staticDir));
const trustProxy = parseBooleanFlag(parsed.TRUST_PROXY, isProduction);
const adminEmails = parseCsvList(parsed.ADMIN_EMAILS).map((email) => email.toLowerCase());
const backupEnabled = parseBooleanFlag(
  parsed.BACKUP_ENABLED,
  parsed.NODE_ENV !== "test",
);
const useSecureCookies =
  betterAuthUrl.startsWith("https://") ||
  Boolean(publicBaseUrl?.startsWith("https://"));

export const env = {
  ...parsed,
  isProduction,
  BETTER_AUTH_SECRET: authSecret,
  PUBLIC_BASE_URL: publicBaseUrl,
  BETTER_AUTH_URL: betterAuthUrl,
  WEB_ORIGIN: webOrigin,
  CORS_ORIGINS: [...corsOriginSet] as readonly string[],
  TRUST_PROXY: trustProxy,
  SERVE_STATIC: serveStatic,
  STATIC_DIR: staticDir,
  ADMIN_EMAILS: adminEmails as readonly string[],
  BACKUP_ENABLED: backupEnabled,
  USE_SECURE_COOKIES: useSecureCookies,
  DATA_DIR: resolvedDataDir,
  DB_PATH: parsed.DB_PATH ? path.resolve(parsed.DB_PATH) : path.join(resolvedDataDir, "merak.db"),
  MEDIA_DIR: parsed.MEDIA_DIR ? path.resolve(parsed.MEDIA_DIR) : path.join(resolvedDataDir, "media"),
  BACKUP_DIR: parsed.BACKUP_DIR
    ? path.resolve(parsed.BACKUP_DIR)
    : path.join(resolvedDataDir, "backups"),
} as const;

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const DEV_BETTER_AUTH_SECRET = "merak-dev-secret-change-in-production-32chars";

export type DbProvider = "sqlite" | "postgres";
export type StorageProvider = "local" | "supabase" | "gcs";
export type DatabaseSslMode = "auto" | "disable" | "require" | "no-verify";
export type AuthCookieSameSite = "lax" | "strict" | "none";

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

function normalizeOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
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
  DB_PROVIDER: z.enum(["sqlite", "postgres"]).optional(),
  DB_PATH: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  DATABASE_SSL: z.enum(["auto", "disable", "require", "no-verify"]).default("auto"),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_AUTO_MIGRATE: z.string().optional(),
  CLOUD_SQL_CONNECTION_NAME: z.string().optional(),
  STORAGE_PROVIDER: z.enum(["local", "supabase", "gcs"]).optional(),
  MEDIA_DIR: z.string().optional(),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  SUPABASE_SECRET_KEY: z.string().optional(),
  SUPABASE_STORAGE_BUCKET: z.string().optional(),
  SUPABASE_STORAGE_AUTO_CREATE_BUCKET: z.string().optional(),
  GCS_BUCKET: z.string().optional(),
  FIREBASE_STORAGE_BUCKET: z.string().optional(),
  GCS_KEY_PREFIX: z.string().optional(),
  GCS_PROJECT_ID: z.string().optional(),
  GCS_CREDENTIALS_JSON: z.string().optional(),
  STORAGE_EMULATOR_HOST: z.string().optional(),
  BACKUP_DIR: z.string().optional(),
  BACKUP_ENABLED: z.string().optional(),
  BACKUP_INTERVAL_HOURS: z.coerce.number().min(0.25).max(24 * 30).default(6),
  BACKUP_RETENTION_COUNT: z.coerce.number().int().min(1).max(365).default(30),
  REVISION_GC_ENABLED: z.string().optional(),
  REVISION_GC_INTERVAL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
  REVISION_GC_GRACE_MINUTES: z.coerce.number().int().min(1).max(1440).default(60),
  REVISION_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).optional(),
  REVISION_RETENTION_MAX_PER_NODE: z.coerce.number().int().min(10).max(10000).optional(),
  BETTER_AUTH_SECRET: z.string().min(16).optional(),
  PUBLIC_BASE_URL: z.string().url().optional(),
  PUBLIC_WS_URL: z.string().optional(),
  BETTER_AUTH_URL: z.string().url().optional(),
  WEB_ORIGIN: z.string().optional(),
  CORS_ORIGINS: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  FIREBASE_HOSTING_COOKIE: z.string().optional(),
  AUTH_COOKIE_NAME: z.string().optional(),
  AUTH_COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).optional(),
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

const databaseUrl = normalizeOptionalString(parsed.DATABASE_URL);
const cloudSqlConnectionName = normalizeOptionalString(parsed.CLOUD_SQL_CONNECTION_NAME);
const dbProvider: DbProvider =
  parsed.DB_PROVIDER ?? (databaseUrl || cloudSqlConnectionName ? "postgres" : "sqlite");

if (dbProvider === "postgres" && !databaseUrl && !cloudSqlConnectionName) {
  throw new Error(
    "DATABASE_URL (or CLOUD_SQL_CONNECTION_NAME) is required when DB_PROVIDER=postgres.",
  );
}

const supabaseUrl = parsed.SUPABASE_URL ? stripTrailingSlash(parsed.SUPABASE_URL) : undefined;
const supabaseKey =
  normalizeOptionalString(parsed.SUPABASE_SERVICE_ROLE_KEY) ??
  normalizeOptionalString(parsed.SUPABASE_SECRET_KEY);
const supabaseBucket = normalizeOptionalString(parsed.SUPABASE_STORAGE_BUCKET) ?? "merak-media";
const supabaseAutoCreateBucket = parseBooleanFlag(
  parsed.SUPABASE_STORAGE_AUTO_CREATE_BUCKET,
  true,
);

const gcsBucket =
  normalizeOptionalString(parsed.GCS_BUCKET) ??
  normalizeOptionalString(parsed.FIREBASE_STORAGE_BUCKET);
const gcsKeyPrefix = (normalizeOptionalString(parsed.GCS_KEY_PREFIX) ?? "media").replace(
  /^\/+|\/+$/g,
  "",
);
const gcsProjectId = normalizeOptionalString(parsed.GCS_PROJECT_ID);
const gcsCredentialsJson = normalizeOptionalString(parsed.GCS_CREDENTIALS_JSON);
const storageEmulatorHost = normalizeOptionalString(parsed.STORAGE_EMULATOR_HOST)
  ? stripTrailingSlash(normalizeOptionalString(parsed.STORAGE_EMULATOR_HOST)!)
  : undefined;

const storageProvider: StorageProvider =
  parsed.STORAGE_PROVIDER ??
  (gcsBucket ? "gcs" : supabaseUrl && supabaseKey ? "supabase" : "local");

if (storageProvider === "supabase" && (!supabaseUrl || !supabaseKey)) {
  throw new Error(
    "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) are required when STORAGE_PROVIDER=supabase.",
  );
}
if (storageProvider === "gcs" && !gcsBucket) {
  throw new Error(
    "GCS_BUCKET (or FIREBASE_STORAGE_BUCKET) is required when STORAGE_PROVIDER=gcs.",
  );
}

const resolvedDataDir = path.resolve(parsed.DATA_DIR);
const publicBaseUrl = parsed.PUBLIC_BASE_URL
  ? stripTrailingSlash(parsed.PUBLIC_BASE_URL)
  : undefined;
const publicWsUrl = normalizeOptionalString(parsed.PUBLIC_WS_URL)
  ? stripTrailingSlash(normalizeOptionalString(parsed.PUBLIC_WS_URL)!)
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
const databaseAutoMigrate = parseBooleanFlag(parsed.DATABASE_AUTO_MIGRATE, true);
const firebaseHostingCookie = parseBooleanFlag(parsed.FIREBASE_HOSTING_COOKIE, false);
const authCookieName =
  normalizeOptionalString(parsed.AUTH_COOKIE_NAME) ??
  (firebaseHostingCookie ? "__session" : undefined);
const authCookieSameSite = parsed.AUTH_COOKIE_SAMESITE;
const adminEmails = parseCsvList(parsed.ADMIN_EMAILS).map((email) => email.toLowerCase());
const backupEnabled =
  dbProvider === "sqlite"
    ? parseBooleanFlag(parsed.BACKUP_ENABLED, parsed.NODE_ENV !== "test")
    : false;
const revisionGcEnabled = parseBooleanFlag(
  parsed.REVISION_GC_ENABLED,
  parsed.NODE_ENV !== "test",
);
const useSecureCookies =
  betterAuthUrl.startsWith("https://") ||
  Boolean(publicBaseUrl?.startsWith("https://"));

export const env = {
  ...parsed,
  isProduction,
  DB_PROVIDER: dbProvider,
  DATABASE_URL: databaseUrl,
  DATABASE_AUTO_MIGRATE: databaseAutoMigrate,
  CLOUD_SQL_CONNECTION_NAME: cloudSqlConnectionName,
  STORAGE_PROVIDER: storageProvider,
  SUPABASE_URL: supabaseUrl,
  SUPABASE_SERVICE_ROLE_KEY: supabaseKey,
  SUPABASE_STORAGE_BUCKET: supabaseBucket,
  SUPABASE_STORAGE_AUTO_CREATE_BUCKET: supabaseAutoCreateBucket,
  GCS_BUCKET: gcsBucket,
  GCS_KEY_PREFIX: gcsKeyPrefix,
  GCS_PROJECT_ID: gcsProjectId,
  GCS_CREDENTIALS_JSON: gcsCredentialsJson,
  STORAGE_EMULATOR_HOST: storageEmulatorHost,
  BETTER_AUTH_SECRET: authSecret,
  PUBLIC_BASE_URL: publicBaseUrl,
  PUBLIC_WS_URL: publicWsUrl,
  BETTER_AUTH_URL: betterAuthUrl,
  WEB_ORIGIN: webOrigin,
  CORS_ORIGINS: [...corsOriginSet] as readonly string[],
  TRUST_PROXY: trustProxy,
  FIREBASE_HOSTING_COOKIE: firebaseHostingCookie,
  AUTH_COOKIE_NAME: authCookieName,
  AUTH_COOKIE_SAMESITE: authCookieSameSite,
  SERVE_STATIC: serveStatic,
  STATIC_DIR: staticDir,
  ADMIN_EMAILS: adminEmails as readonly string[],
  BACKUP_ENABLED: backupEnabled,
  REVISION_GC_ENABLED: revisionGcEnabled,
  USE_SECURE_COOKIES: useSecureCookies,
  DATA_DIR: resolvedDataDir,
  DB_PATH: parsed.DB_PATH ? path.resolve(parsed.DB_PATH) : path.join(resolvedDataDir, "merak.db"),
  MEDIA_DIR: parsed.MEDIA_DIR ? path.resolve(parsed.MEDIA_DIR) : path.join(resolvedDataDir, "media"),
  BACKUP_DIR: parsed.BACKUP_DIR
    ? path.resolve(parsed.BACKUP_DIR)
    : path.join(resolvedDataDir, "backups"),
} as const;

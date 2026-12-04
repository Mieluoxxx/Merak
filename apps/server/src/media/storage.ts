import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Storage, type StorageOptions } from "@google-cloud/storage";
import { createClient } from "@supabase/supabase-js";
import { env, type StorageProvider } from "../env.js";

export interface MediaStorageWriteOptions {
  contentType?: string;
}

export interface MediaStorage {
  readonly provider: StorageProvider;
  ensureReady?(): Promise<void>;
  write(storageKey: string, data: Buffer, options?: MediaStorageWriteOptions): Promise<void>;
  exists(storageKey: string): Promise<boolean>;
  read(storageKey: string): Promise<Buffer | null>;
  delete(storageKey: string): Promise<void>;
}

export function computeSha256(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function buildStorageKey(scopeKey: string, sha256: string): string {
  const safeScope = scopeKey.replace(/[^A-Za-z0-9_-]/g, "_");
  const safeHash = sha256.replace(/[^a-f0-9]/gi, "");
  if (!safeScope || !safeHash) {
    throw new Error("Invalid media storage key components");
  }
  return `${safeScope}/${safeHash}`;
}

export function normalizeStorageKey(storageKey: string): string {
  const cleaned = storageKey.replace(/\\/g, "/").replace(/^\/+/, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some((seg) => seg === "." || seg === ".." || seg.includes("\0"))
  ) {
    throw new Error("Invalid media storage key");
  }
  return segments.join("/");
}

export function resolveStoragePath(mediaDir: string, storageKey: string): string {
  const root = path.resolve(mediaDir);
  const fullPath = path.resolve(root, normalizeStorageKey(storageKey));
  if (fullPath !== root && !fullPath.startsWith(`${root}${path.sep}`)) {
    throw new Error("Invalid media storage path");
  }
  return fullPath;
}

export async function writeMediaFile(
  mediaDir: string,
  storageKey: string,
  data: Buffer,
): Promise<void> {
  const filePath = resolveStoragePath(mediaDir, storageKey);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, data);
}

export async function mediaFileExists(
  mediaDir: string,
  storageKey: string,
): Promise<boolean> {
  const filePath = resolveStoragePath(mediaDir, storageKey);
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readMediaFile(
  mediaDir: string,
  storageKey: string,
): Promise<Buffer | null> {
  const filePath = resolveStoragePath(mediaDir, storageKey);
  try {
    return await fs.readFile(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function deleteMediaFile(
  mediaDir: string,
  storageKey: string,
): Promise<void> {
  const filePath = resolveStoragePath(mediaDir, storageKey);
  try {
    await fs.unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
}

export function createLocalMediaStorage(mediaDir: string): MediaStorage {
  return {
    provider: "local",
    async ensureReady(): Promise<void> {
      await fs.mkdir(mediaDir, { recursive: true });
    },
    async write(storageKey, data): Promise<void> {
      await writeMediaFile(mediaDir, storageKey, data);
    },
    async exists(storageKey): Promise<boolean> {
      return mediaFileExists(mediaDir, storageKey);
    },
    async read(storageKey): Promise<Buffer | null> {
      return readMediaFile(mediaDir, storageKey);
    },
    async delete(storageKey): Promise<void> {
      await deleteMediaFile(mediaDir, storageKey);
    },
  };
}

export interface SupabaseMediaStorageOptions {
  url: string;
  serviceRoleKey: string;
  bucket: string;
  autoCreateBucket?: boolean;
}

function isSupabaseNotFoundError(error: {
  message?: string;
  status?: number;
  statusCode?: string;
  code?: string;
}): boolean {
  if (error.status === 404 || error.statusCode === "404") return true;
  if (error.code === "NoSuchKey" || error.code === "NoSuchBucket") return true;
  const msg = (error.message ?? "").toLowerCase();
  return msg.includes("not found") || msg.includes("object not found");
}

function isSupabaseAlreadyExistsError(error: {
  message?: string;
  status?: number;
  statusCode?: string;
  code?: string;
}): boolean {
  if (error.status === 409 || error.statusCode === "409") return true;
  if (error.code === "ResourceAlreadyExists" || error.code === "Duplicate") return true;
  const msg = (error.message ?? "").toLowerCase();
  return msg.includes("already exists");
}

export function createSupabaseMediaStorage(
  opts: SupabaseMediaStorageOptions,
): MediaStorage {
  const client = createClient(opts.url, opts.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  const bucket = opts.bucket;
  const autoCreateBucket = opts.autoCreateBucket ?? true;
  let bucketChecked = false;

  async function ensureBucket(): Promise<void> {
    if (bucketChecked) return;
    const { error: getErr } = await client.storage.getBucket(bucket);
    if (!getErr) {
      bucketChecked = true;
      return;
    }

    const errInfo = getErr as {
      message?: string;
      status?: number;
      statusCode?: string;
      code?: string;
    };
    if (!autoCreateBucket || !isSupabaseNotFoundError(errInfo)) {
      throw new Error(`Supabase Storage bucket "${bucket}" error: ${getErr.message}`);
    }

    const { error: createErr } = await client.storage.createBucket(bucket, {
      public: false,
    });
    if (createErr) {
      const createErrInfo = createErr as {
        message?: string;
        status?: number;
        statusCode?: string;
        code?: string;
      };
      if (!isSupabaseAlreadyExistsError(createErrInfo)) {
        throw new Error(
          `Failed to create Supabase Storage bucket "${bucket}": ${createErr.message}`,
        );
      }
    }
    bucketChecked = true;
  }

  return {
    provider: "supabase",
    ensureReady: ensureBucket,
    async write(storageKey, data, options): Promise<void> {
      await ensureBucket();
      const key = normalizeStorageKey(storageKey);
      const { error } = await client.storage.from(bucket).upload(key, data, {
        contentType: options?.contentType ?? "application/octet-stream",
        cacheControl: "31536000",
        upsert: true,
      });
      if (error) {
        throw new Error(`Supabase Storage upload failed for "${key}": ${error.message}`);
      }
    },
    async exists(storageKey): Promise<boolean> {
      await ensureBucket();
      const key = normalizeStorageKey(storageKey);
      const { data, error } = await client.storage.from(bucket).exists(key);
      if (data) return true;
      if (!error) return false;
      const errInfo = error as {
        message?: string;
        status?: number;
        statusCode?: string;
        code?: string;
      };
      if (isSupabaseNotFoundError(errInfo)) {
        return false;
      }
      throw new Error(`Supabase Storage exists check failed for "${key}": ${error.message}`);
    },
    async read(storageKey): Promise<Buffer | null> {
      await ensureBucket();
      const key = normalizeStorageKey(storageKey);
      const { data, error } = await client.storage.from(bucket).download(key);
      if (error) {
        const errInfo = error as {
          message?: string;
          status?: number;
          statusCode?: string;
          code?: string;
        };
        if (isSupabaseNotFoundError(errInfo)) {
          return null;
        }
        throw new Error(`Supabase Storage download failed for "${key}": ${error.message}`);
      }
      if (!data) return null;
      return Buffer.from(await data.arrayBuffer());
    },
    async delete(storageKey): Promise<void> {
      await ensureBucket();
      const key = normalizeStorageKey(storageKey);
      const { error } = await client.storage.from(bucket).remove([key]);
      if (error) {
        const errInfo = error as {
          message?: string;
          status?: number;
          statusCode?: string;
          code?: string;
        };
        if (!isSupabaseNotFoundError(errInfo)) {
          throw new Error(`Supabase Storage delete failed for "${key}": ${error.message}`);
        }
      }
    },
  };
}

export interface GcsMediaStorageOptions {
  bucket: string;
  keyPrefix?: string;
  projectId?: string;
  credentialsJson?: string;
  apiEndpoint?: string;
}

function isGcsNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: number | string };
  return record.code === 404 || record.code === "404";
}

export function createGcsMediaStorage(opts: GcsMediaStorageOptions): MediaStorage {
  const storageOpts: StorageOptions = {};
  if (opts.projectId) {
    storageOpts.projectId = opts.projectId;
  }
  if (opts.apiEndpoint) {
    storageOpts.apiEndpoint = opts.apiEndpoint;
  }
  if (opts.credentialsJson) {
    const parsedCreds = JSON.parse(opts.credentialsJson) as {
      client_email?: string;
      private_key?: string;
      project_id?: string;
    };
    storageOpts.credentials = parsedCreds;
    if (!storageOpts.projectId && parsedCreds.project_id) {
      storageOpts.projectId = parsedCreds.project_id;
    }
  }

  const storage = new Storage(storageOpts);
  const bucket = storage.bucket(opts.bucket);
  const keyPrefix = (opts.keyPrefix ?? "").replace(/^\/+|\/+$/g, "");

  function objectNameFor(storageKey: string): string {
    const normalized = normalizeStorageKey(storageKey);
    return keyPrefix ? `${keyPrefix}/${normalized}` : normalized;
  }

  return {
    provider: "gcs",
    async ensureReady(): Promise<void> {
      if (opts.apiEndpoint) {
        return;
      }
      const [exists] = await bucket.exists();
      if (!exists) {
        throw new Error(`GCS / Firebase Storage bucket "${opts.bucket}" does not exist or is inaccessible.`);
      }
    },
    async write(storageKey, data, options): Promise<void> {
      const file = bucket.file(objectNameFor(storageKey));
      await file.save(data, {
        resumable: false,
        contentType: options?.contentType ?? "application/octet-stream",
        metadata: {
          cacheControl: "private, max-age=31536000, immutable",
        },
      });
    },
    async exists(storageKey): Promise<boolean> {
      const file = bucket.file(objectNameFor(storageKey));
      const [exists] = await file.exists();
      return exists;
    },
    async read(storageKey): Promise<Buffer | null> {
      const file = bucket.file(objectNameFor(storageKey));
      try {
        const [buf] = await file.download();
        return buf;
      } catch (err) {
        if (isGcsNotFoundError(err)) {
          return null;
        }
        throw err;
      }
    },
    async delete(storageKey): Promise<void> {
      const file = bucket.file(objectNameFor(storageKey));
      await file.delete({ ignoreNotFound: true });
    },
  };
}

export function createConfiguredMediaStorage(overrideMediaDir?: string): MediaStorage {
  if (overrideMediaDir) {
    return createLocalMediaStorage(overrideMediaDir);
  }

  if (env.STORAGE_PROVIDER === "supabase") {
    return createSupabaseMediaStorage({
      url: env.SUPABASE_URL!,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY!,
      bucket: env.SUPABASE_STORAGE_BUCKET,
      autoCreateBucket: env.SUPABASE_STORAGE_AUTO_CREATE_BUCKET,
    });
  }

  if (env.STORAGE_PROVIDER === "gcs") {
    return createGcsMediaStorage({
      bucket: env.GCS_BUCKET!,
      keyPrefix: env.GCS_KEY_PREFIX,
      projectId: env.GCS_PROJECT_ID,
      credentialsJson: env.GCS_CREDENTIALS_JSON,
      apiEndpoint: env.STORAGE_EMULATOR_HOST,
    });
  }

  return createLocalMediaStorage(env.MEDIA_DIR);
}

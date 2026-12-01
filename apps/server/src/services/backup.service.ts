import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  type BackupOverviewDto,
  type BackupSnapshotDto,
  backupSnapshotDtoSchema,
  type BackupTrigger,
} from "@merak/shared";
import Database from "better-sqlite3";
import { env } from "../env.js";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "./errors.js";
import type { AuthContext, BackupService } from "./types.js";

const SNAPSHOT_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const SCHEDULER_POLL_MS = 15 * 60 * 1000;
const STARTUP_CHECK_DELAY_MS = 15 * 1000;

export interface BackupServiceDeps {
  sqlite: InstanceType<typeof Database> | null;
  dbPath?: string;
  mediaDir?: string;
  backupDir?: string;
  enabled?: boolean;
  intervalHours?: number;
  retentionCount?: number;
}

function assertInstanceAdmin(ctx: AuthContext): void {
  if (ctx.authType === "mcp-token") {
    throw new ForbiddenError("MCP tokens cannot access instance backups");
  }
  if (!ctx.isAdmin) {
    throw new ForbiddenError("Administrator privileges are required");
  }
}

function formatSnapshotId(trigger: BackupTrigger, now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  return `${stamp}_${trigger}`;
}

function assertValidSnapshotId(snapshotId: string): string {
  const trimmed = snapshotId.trim();
  if (!trimmed || trimmed.startsWith(".") || !SNAPSHOT_ID_PATTERN.test(trimmed)) {
    throw new NotFoundError("Backup snapshot not found");
  }
  return trimmed;
}

function resolveSnapshotDir(snapshotsDir: string, snapshotId: string): string {
  const safeId = assertValidSnapshotId(snapshotId);
  const root = path.resolve(snapshotsDir);
  const fullPath = path.resolve(root, safeId);
  if (fullPath !== root && !fullPath.startsWith(`${root}${path.sep}`)) {
    throw new NotFoundError("Backup snapshot not found");
  }
  return fullPath;
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export function verifySqliteIntegrity(dbFilePath: string): boolean {
  const conn = new Database(dbFilePath, { readonly: true, fileMustExist: true });
  try {
    const rows = conn.pragma("integrity_check") as Array<Record<string, unknown>>;
    if (rows.length !== 1) return false;
    const firstVal = Object.values(rows[0] ?? {})[0];
    return firstVal === "ok";
  } finally {
    conn.close();
  }
}

async function collectFilesRecursive(
  rootDir: string,
  currentDir = rootDir,
): Promise<Array<{ relPath: string; fullPath: string; size: number }>> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(currentDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }

  const out: Array<{ relPath: string; fullPath: string; size: number }> = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const nested = await collectFilesRecursive(rootDir, fullPath);
      out.push(...nested);
    } else if (entry.isFile()) {
      const stat = await fsp.stat(fullPath);
      out.push({
        relPath: path.relative(rootDir, fullPath),
        fullPath,
        size: stat.size,
      });
    }
  }
  return out;
}

async function copyFileAtomically(srcPath: string, destPath: string): Promise<void> {
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const tmpDest = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fsp.copyFile(srcPath, tmpDest);
    await fsp.rename(tmpDest, destPath);
  } catch (err) {
    await fsp.rm(tmpDest, { force: true }).catch(() => {});
    throw err;
  }
}

async function syncMediaIncremental(
  srcDir: string,
  destDir: string,
): Promise<{ syncedFiles: number; totalFiles: number; totalBytes: number }> {
  await fsp.mkdir(destDir, { recursive: true });
  const sourceFiles = await collectFilesRecursive(srcDir);
  let syncedFiles = 0;

  for (const file of sourceFiles) {
    const targetPath = path.join(destDir, file.relPath);
    let alreadyExists = false;
    try {
      const targetStat = await fsp.stat(targetPath);
      if (targetStat.isFile() && targetStat.size === file.size) {
        alreadyExists = true;
      }
    } catch {
      alreadyExists = false;
    }

    if (!alreadyExists) {
      await copyFileAtomically(file.fullPath, targetPath);
      syncedFiles += 1;
    }
  }

  const archiveFiles = await collectFilesRecursive(destDir);
  const totalBytes = archiveFiles.reduce((acc, f) => acc + f.size, 0);
  return {
    syncedFiles,
    totalFiles: archiveFiles.length,
    totalBytes,
  };
}

export async function readSnapshotsFromDisk(
  snapshotsDir: string,
): Promise<BackupSnapshotDto[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(snapshotsDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }

  const snapshots: BackupSnapshotDto[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const manifestPath = path.join(snapshotsDir, entry.name, "manifest.json");
    try {
      const raw = await fsp.readFile(manifestPath, "utf8");
      const parsed = backupSnapshotDtoSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        snapshots.push(parsed.data);
      }
    } catch {
      // Skip incomplete or malformed directories.
    }
  }

  snapshots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return snapshots;
}

export async function restoreBackupSnapshot(opts: {
  snapshotId: string;
  dbPath: string;
  mediaDir: string;
  backupDir: string;
}): Promise<{
  restoredId: string;
  preRestoreBackupId: string | null;
  mediaRestoredFiles: number;
  integrityOk: boolean;
}> {
  const snapshotsDir = path.join(opts.backupDir, "snapshots");
  const backupMediaDir = path.join(opts.backupDir, "media");
  const snapshotDir = resolveSnapshotDir(snapshotsDir, opts.snapshotId);
  const snapshotDbPath = path.join(snapshotDir, "merak.db");

  try {
    await fsp.access(snapshotDbPath, fs.constants.R_OK);
  } catch {
    throw new NotFoundError(`Snapshot "${opts.snapshotId}" database file not found`);
  }

  if (!verifySqliteIntegrity(snapshotDbPath)) {
    throw new Error(`Snapshot "${opts.snapshotId}" failed SQLite integrity_check`);
  }

  const manifestRaw = await fsp.readFile(path.join(snapshotDir, "manifest.json"), "utf8");
  const manifest = backupSnapshotDtoSchema.parse(JSON.parse(manifestRaw));
  const actualSha = await computeFileSha256(snapshotDbPath);
  if (actualSha !== manifest.dbSha256) {
    throw new Error(
      `Snapshot "${opts.snapshotId}" SHA-256 mismatch (expected ${manifest.dbSha256}, got ${actualSha})`,
    );
  }

  // Capture a pre-restore safety snapshot if a live database already exists.
  let preRestoreBackupId: string | null = null;
  if (fs.existsSync(opts.dbPath)) {
    const liveConn = new Database(opts.dbPath);
    try {
      const safetyId = formatSnapshotId("pre-restore");
      const tmpDir = path.join(snapshotsDir, `.tmp-${safetyId}`);
      const finalDir = path.join(snapshotsDir, safetyId);
      const tmpDb = path.join(tmpDir, "merak.db");
      await fsp.mkdir(tmpDir, { recursive: true });
      try {
        await liveConn.backup(tmpDb);
        const safetyOk = verifySqliteIntegrity(tmpDb);
        const safetyStat = await fsp.stat(tmpDb);
        const safetySha = await computeFileSha256(tmpDb);
        const safetyManifest: BackupSnapshotDto = {
          id: safetyId,
          trigger: "pre-restore",
          createdAt: new Date().toISOString(),
          dbBytes: safetyStat.size,
          dbSha256: safetySha,
          integrityOk: safetyOk,
          mediaSyncedFiles: 0,
          mediaTotalFiles: 0,
          mediaTotalBytes: 0,
        };
        await fsp.writeFile(
          path.join(tmpDir, "manifest.json"),
          JSON.stringify(safetyManifest, null, 2),
          "utf8",
        );
        await fsp.rename(tmpDir, finalDir);
        preRestoreBackupId = safetyId;
      } catch (err) {
        await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        throw err;
      }
    } finally {
      liveConn.close();
    }
  }

  await fsp.mkdir(path.dirname(opts.dbPath), { recursive: true });
  await copyFileAtomically(snapshotDbPath, opts.dbPath);
  await fsp.rm(`${opts.dbPath}-wal`, { force: true });
  await fsp.rm(`${opts.dbPath}-shm`, { force: true });

  const mediaSync = await syncMediaIncremental(backupMediaDir, opts.mediaDir);
  const integrityOk = verifySqliteIntegrity(opts.dbPath);
  if (!integrityOk) {
    throw new Error("Restored database failed post-restore integrity_check");
  }

  return {
    restoredId: manifest.id,
    preRestoreBackupId,
    mediaRestoredFiles: mediaSync.syncedFiles,
    integrityOk,
  };
}

export function createBackupService(deps: BackupServiceDeps): BackupService {
  const sqlite = deps.sqlite;
  const mediaDir = deps.mediaDir ?? env.MEDIA_DIR;
  const backupDir = deps.backupDir ?? env.BACKUP_DIR;
  const enabled = Boolean(sqlite) && (deps.enabled ?? env.BACKUP_ENABLED);
  const intervalHours = deps.intervalHours ?? env.BACKUP_INTERVAL_HOURS;
  const retentionCount = deps.retentionCount ?? env.BACKUP_RETENTION_COUNT;

  const snapshotsDir = path.join(backupDir, "snapshots");
  const backupMediaDir = path.join(backupDir, "media");

  let activeBackupPromise: Promise<BackupSnapshotDto> | null = null;
  let lastError: string | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  async function pruneOldSnapshots(): Promise<void> {
    const snapshots = await readSnapshotsFromDisk(snapshotsDir);
    if (snapshots.length <= retentionCount) return;
    const toRemove = snapshots.slice(retentionCount);
    for (const old of toRemove) {
      const target = resolveSnapshotDir(snapshotsDir, old.id);
      await fsp.rm(target, { recursive: true, force: true });
    }
  }

  async function executeBackup(trigger: BackupTrigger): Promise<BackupSnapshotDto> {
    if (!sqlite) {
      throw new BadRequestError(
        "Built-in SQLite backups are disabled when DB_PROVIDER=postgres. Use Supabase / Cloud SQL backups or pg_dump instead.",
      );
    }

    await fsp.mkdir(snapshotsDir, { recursive: true });
    const snapshotId = formatSnapshotId(trigger);
    const tmpDir = path.join(snapshotsDir, `.tmp-${snapshotId}`);
    const finalDir = path.join(snapshotsDir, snapshotId);
    const tmpDbPath = path.join(tmpDir, "merak.db");

    await fsp.mkdir(tmpDir, { recursive: true });
    try {
      await sqlite.backup(tmpDbPath);

      const integrityOk = verifySqliteIntegrity(tmpDbPath);
      if (!integrityOk) {
        throw new Error("SQLite backup integrity_check did not return ok");
      }

      const stat = await fsp.stat(tmpDbPath);
      const dbSha256 = await computeFileSha256(tmpDbPath);
      const mediaResult = await syncMediaIncremental(mediaDir, backupMediaDir);

      const manifest: BackupSnapshotDto = {
        id: snapshotId,
        trigger,
        createdAt: new Date().toISOString(),
        dbBytes: stat.size,
        dbSha256,
        integrityOk,
        mediaSyncedFiles: mediaResult.syncedFiles,
        mediaTotalFiles: mediaResult.totalFiles,
        mediaTotalBytes: mediaResult.totalBytes,
      };

      await fsp.writeFile(
        path.join(tmpDir, "manifest.json"),
        JSON.stringify(manifest, null, 2),
        "utf8",
      );

      await fsp.rename(tmpDir, finalDir);
      lastError = null;
      await pruneOldSnapshots();
      return manifest;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  async function runSerializedBackup(trigger: BackupTrigger): Promise<BackupSnapshotDto> {
    if (!sqlite) {
      throw new BadRequestError(
        "Built-in SQLite backups are disabled when DB_PROVIDER=postgres. Use Supabase / Cloud SQL backups or pg_dump instead.",
      );
    }
    if (activeBackupPromise) {
      throw new ConflictError("A backup job is already in progress");
    }
    const promise = executeBackup(trigger).finally(() => {
      if (activeBackupPromise === promise) {
        activeBackupPromise = null;
      }
    });
    activeBackupPromise = promise;
    return promise;
  }

  async function checkAndRunScheduledBackup(): Promise<void> {
    if (!sqlite || activeBackupPromise) return;
    try {
      const existing = await readSnapshotsFromDisk(snapshotsDir);
      const latestMs = existing[0] ? Date.parse(existing[0].createdAt) : 0;
      const intervalMs = intervalHours * 60 * 60 * 1000;
      if (!latestMs || Number.isNaN(latestMs) || Date.now() - latestMs >= intervalMs) {
        const snapshot = await runSerializedBackup("auto");
        console.log(
          `[merak:backup] automatic snapshot ${snapshot.id} created (${snapshot.dbBytes} bytes DB, ${snapshot.mediaSyncedFiles} new media)`,
        );
      }
    } catch (err) {
      console.error("[merak:backup] scheduled backup failed:", err);
    }
  }

  return {
    async getOverview(ctx: AuthContext): Promise<BackupOverviewDto> {
      assertInstanceAdmin(ctx);
      if (!sqlite) {
        return {
          enabled: false,
          running: false,
          backupDir: "Managed externally (PostgreSQL / Object Storage)",
          intervalHours,
          retentionCount,
          lastBackupAt: null,
          lastError: null,
          mediaArchiveFiles: 0,
          mediaArchiveBytes: 0,
          snapshots: [],
          managedMode: true,
          dbProvider: env.DB_PROVIDER,
          storageProvider: env.STORAGE_PROVIDER,
        };
      }

      const [snapshots, mediaFiles] = await Promise.all([
        readSnapshotsFromDisk(snapshotsDir),
        collectFilesRecursive(backupMediaDir),
      ]);
      const mediaArchiveBytes = mediaFiles.reduce((sum, f) => sum + f.size, 0);
      return {
        enabled,
        running: activeBackupPromise !== null,
        backupDir,
        intervalHours,
        retentionCount,
        lastBackupAt: snapshots[0]?.createdAt ?? null,
        lastError,
        mediaArchiveFiles: mediaFiles.length,
        mediaArchiveBytes,
        snapshots,
        managedMode: false,
        dbProvider: "sqlite",
        storageProvider: env.STORAGE_PROVIDER,
      };
    },

    async createBackupNow(
      ctx: AuthContext,
      trigger: BackupTrigger = "manual",
    ): Promise<BackupSnapshotDto> {
      assertInstanceAdmin(ctx);
      return runSerializedBackup(trigger);
    },

    async runScheduledOrCliBackup(
      trigger: BackupTrigger = "cli",
    ): Promise<BackupSnapshotDto> {
      return runSerializedBackup(trigger);
    },

    async getSnapshotDbFile(
      ctx: AuthContext,
      snapshotId: string,
    ): Promise<{ filePath: string; filename: string; sizeBytes: number; sha256: string }> {
      assertInstanceAdmin(ctx);
      if (!sqlite) {
        throw new NotFoundError("Backup snapshot not found");
      }
      const dir = resolveSnapshotDir(snapshotsDir, snapshotId);
      const filePath = path.join(dir, "merak.db");
      const manifestPath = path.join(dir, "manifest.json");
      try {
        const [stat, manifestRaw] = await Promise.all([
          fsp.stat(filePath),
          fsp.readFile(manifestPath, "utf8"),
        ]);
        const manifest = backupSnapshotDtoSchema.parse(JSON.parse(manifestRaw));
        return {
          filePath,
          filename: `merak-${manifest.id}.db`,
          sizeBytes: stat.size,
          sha256: manifest.dbSha256,
        };
      } catch {
        throw new NotFoundError("Backup snapshot not found");
      }
    },

    async deleteSnapshot(ctx: AuthContext, snapshotId: string): Promise<void> {
      assertInstanceAdmin(ctx);
      if (!sqlite) {
        throw new NotFoundError("Backup snapshot not found");
      }
      const dir = resolveSnapshotDir(snapshotsDir, snapshotId);
      try {
        const stat = await fsp.stat(dir);
        if (!stat.isDirectory()) {
          throw new NotFoundError("Backup snapshot not found");
        }
      } catch {
        throw new NotFoundError("Backup snapshot not found");
      }
      await fsp.rm(dir, { recursive: true, force: true });
    },

    startScheduler(): void {
      if (!sqlite || !enabled) return;
      if (startupTimer || pollTimer) return;

      startupTimer = setTimeout(() => {
        startupTimer = null;
        void checkAndRunScheduledBackup();
      }, STARTUP_CHECK_DELAY_MS);
      startupTimer.unref();

      pollTimer = setInterval(() => {
        void checkAndRunScheduledBackup();
      }, SCHEDULER_POLL_MS);
      pollTimer.unref();
    },

    stopScheduler(): void {
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    },
  };
}

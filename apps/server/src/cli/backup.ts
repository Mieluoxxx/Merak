import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { env } from "../env.js";
import {
  createBackupService,
  readSnapshotsFromDisk,
  restoreBackupSnapshot,
  verifySqliteIntegrity,
} from "../services/backup.service.js";

function printUsage(): void {
  console.log(`Usage:
  backup create                   Create a hot backup of SQLite DB and sync media archive
  backup list                     List available backup snapshots
  backup verify <snapshotId>      Verify SQLite integrity of a snapshot
  backup restore <snapshotId>     Restore DB and media from a snapshot (stop server first!)`);
}

async function main(): Promise<void> {
  if (env.DB_PROVIDER !== "sqlite") {
    console.error(
      `[merak:backup] Built-in SQLite snapshot CLI is only available when DB_PROVIDER=sqlite (current: ${env.DB_PROVIDER}). Use Supabase / Cloud SQL backups or pg_dump instead.`,
    );
    process.exit(1);
  }

  const [command = "create", targetId] = process.argv.slice(2);
  const snapshotsDir = path.join(env.BACKUP_DIR, "snapshots");

  if (command === "create") {
    if (!fs.existsSync(env.DB_PATH)) {
      console.error(`[merak:backup] Database file does not exist yet: ${env.DB_PATH}`);
      process.exit(1);
    }
    const conn = new Database(env.DB_PATH, { fileMustExist: true });
    conn.pragma("busy_timeout = 5000");
    try {
      const backupService = createBackupService({
        sqlite: conn,
        dbPath: env.DB_PATH,
        mediaDir: env.MEDIA_DIR,
        backupDir: env.BACKUP_DIR,
        enabled: false,
      });
      const snapshot = await backupService.runScheduledOrCliBackup("cli");
      console.log(JSON.stringify(snapshot, null, 2));
    } finally {
      conn.close();
    }
    return;
  }

  if (command === "list") {
    const snapshots = await readSnapshotsFromDisk(snapshotsDir);
    if (snapshots.length === 0) {
      console.log(`No snapshots found in ${snapshotsDir}`);
      return;
    }
    for (const s of snapshots) {
      console.log(
        `${s.id} | ${s.createdAt} | ${s.trigger} | ${s.dbBytes} B | integrity=${s.integrityOk ? "ok" : "FAIL"} | mediaSynced=${s.mediaSyncedFiles}`,
      );
    }
    return;
  }

  if (command === "verify") {
    if (!targetId) {
      console.error("[merak:backup] Missing snapshotId");
      printUsage();
      process.exit(1);
    }
    const dbFile = path.join(snapshotsDir, targetId, "merak.db");
    if (!fs.existsSync(dbFile)) {
      console.error(`[merak:backup] Snapshot DB not found: ${dbFile}`);
      process.exit(1);
    }
    const ok = verifySqliteIntegrity(dbFile);
    console.log(`[merak:backup] ${targetId}: integrity=${ok ? "ok" : "FAILED"}`);
    if (!ok) process.exit(1);
    return;
  }

  if (command === "restore") {
    if (!targetId) {
      console.error("[merak:backup] Missing snapshotId");
      printUsage();
      process.exit(1);
    }
    const result = await restoreBackupSnapshot({
      snapshotId: targetId,
      dbPath: env.DB_PATH,
      mediaDir: env.MEDIA_DIR,
      backupDir: env.BACKUP_DIR,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  printUsage();
  process.exit(1);
}

main().catch((err) => {
  console.error("[merak:backup] error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
